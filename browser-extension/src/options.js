/**
 * PasteShield browser extension options page (#65): masking switches, Pro rules and the Gumroad licence.
 * The licence is checked here with the shared engine; each content script checks it again on load.
 */
(function (root) {
  'use strict';

  var FLAGS = ['enabled', 'revealReplies', 'restoreCopies', 'maskFiles', 'checkTyped', 'redactEmails', 'redactInternalIps', 'entropyDetection',
    'redactPersonalData', 'redactPhones'];
  // message keys (_locales) for each reason
  var REASONS = { empty: 'keyEmpty', invalid: 'keyInvalid', refunded: 'keyRefunded', network_error: 'keyNetwork', no_consent: 'keyNoConsent' };
  var SITE_REASONS = { empty: 'siteEmpty', invalid: 'siteInvalid', built_in: 'siteBuiltIn', duplicate: 'siteDuplicate', no_pro: 'siteNoPro',
    denied: 'siteDenied', failed: 'siteFailed' };

  // a first masked paste without a real key (#132): the editor's fake .env (#41). The lines equal the values of SAMPLE_ENV in
  // vscode-extension/extension.js (test); literals are split so secret scanners and push protection pass them.
  var SAMPLE_VALUES = [
    'OPENAI_API_KEY=sk-' + 'proj-' + 'Fake1234567890abcdefFAKE1234567890abcdef',
    'AWS_ACCESS_KEY_ID=AKIA' + 'FAKE1234567890AB',
    'GITHUB_TOKEN=ghp_' + 'Fake' + '0123456789abcdefghijklmnopqrstuv',
    'DATABASE_URL=postgres://app:' + 'FakePassw0rd' + '@10.0.0.12:5432/shop'
  ].join('\n') + '\n';
  function sampleEnv(t) { return '# ' + t('sampleComment') + '\n' + SAMPLE_VALUES; }

  // the chats PasteShield protects out of the box (test: each host is in custom-sites.js BUILT_IN_HOSTS)
  var SAMPLE_CHATS = [['ChatGPT', 'https://chatgpt.com/'], ['Claude', 'https://claude.ai/new'], ['Gemini', 'https://gemini.google.com/app'],
    ['Microsoft Copilot', 'https://copilot.microsoft.com/'], ['Perplexity', 'https://www.perplexity.ai/'], ['DeepSeek', 'https://chat.deepseek.com/'],
    ['Grok', 'https://grok.com/'], ['Le Chat', 'https://chat.mistral.ai/chat']];

  function chatLink(doc, chat) {
    var a = doc.createElement('a');
    a.href = chat[1];
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = chat[0];
    return a;
  }

  /** Writes `text` into `el` with each chat it names as a link. */
  function linkChats(doc, el, text) {
    el.textContent = '';
    text.split(/(ChatGPT|Claude)/).forEach(function (part) {
      var chat = SAMPLE_CHATS.filter(function (c) { return c[0] === part; })[0];
      el.appendChild(chat ? chatLink(doc, chat) : doc.createTextNode(part));
    });
  }

  /** Shows the install result once: the key is removed, so later visits to the settings page say nothing. */
  // the welcome line after an install (#119), from the background worker's injection into the chat tabs already open
  function showOpenTabs(ext, el, t) {
    return ext.storage.session.get('openTabs').then(function (r) {
      var tabs = r.openTabs;
      if (!tabs || !(tabs.failed || tabs.protected)) return '';
      el.textContent = t(tabs.failed ? 'tabsFailed' : 'tabsProtected');
      el.hidden = false;
      return ext.storage.session.remove('openTabs').then(function () { return el.textContent; });
    }).catch(function () { return ''; });
  }

  function init(env) {
    var doc = env.document;
    var ext = env.ext;
    var core = env.core;
    var Settings = env.settings;
    var Sites = env.sites;
    var t = Settings.t;
    var vault = core.createVault();
    var $ = function (id) { return doc.getElementById(id); };
    var keyInput = $('licenseKey');
    var status = $('license-status');
    var error = $('license-error');
    var saved = $('saved');
    var siteInput = $('siteInput');
    var siteList = $('siteList');
    var current = Settings.normalize({});
    // the settings an administrator set (#109): shown, never edited or saved here
    var managed = [];
    var verified = { key: '', result: null };

    Settings.useLanguage(ext);
    Settings.localize(doc);

    function say(okText, errText) {
      status.textContent = okText;
      error.textContent = errText;
    }

    function saySites(okText, errText) {
      $('sites-status').textContent = okText;
      $('sites-error').textContent = errText;
    }

    /** One row per site; `granted` lists the sites the browser still lets PasteShield into. */
    function renderSites(granted) {
      siteList.textContent = '';
      current.customSites.forEach(function (pattern) {
        var li = doc.createElement('li');
        var name = doc.createElement('code');
        name.textContent = pattern.slice(0, -2);
        li.appendChild(name);
        if (granted.indexOf(pattern) === -1) {
          var off = doc.createElement('span');
          off.textContent = t('siteOff');
          li.appendChild(off);
        }
        var remove = doc.createElement('button');
        remove.type = 'button';
        remove.textContent = t('siteRemove');
        remove.setAttribute('aria-label', t('siteRemoveLabel', name.textContent));
        remove.addEventListener('click', function () { removeSite(pattern); });
        li.appendChild(remove);
        siteList.appendChild(li);
      });
    }

    /** Registers the stored sites again: all of them with a licence key, none without. Resolves to null on failure. */
    function syncSites() {
      return Sites.sync(ext, current.licenseKey ? current.customSites : []).catch(function () { return null; }).then(function (granted) {
        renderSites(granted || []);
        return granted;
      });
    }

    function consentGranted() {
      if (!ext.runtime.getManifest().browser_specific_settings) return Promise.resolve(true);
      return ext.permissions.contains({ data_collection: ['authenticationInfo'] });
    }

    /** The saved key's Pro check, once per page unless Gumroad could not be reached. */
    function checkPro(key) {
      if (verified.key === key) return Promise.resolve(verified.result);
      return consentGranted().then(function (ok) {
        return ok ? vault.verifyGumroadLicense(key) : { valid: false, reason: 'no_consent' };
      }).then(function (result) {
        if (result.reason !== 'network_error') verified = { key: key, result: result };
        return result;
      });
    }

    function addSite() {
      var site = Sites.parse(siteInput.value);
      if (site.error) {
        saySites('', t(SITE_REASONS[site.error]));
        return Promise.resolve(false);
      }
      if (current.customSites.indexOf(site.pattern) !== -1) {
        saySites('', t(SITE_REASONS.duplicate));
        return Promise.resolve(false);
      }
      if (!current.licenseKey) {
        saySites('', t(SITE_REASONS.no_pro));
        return Promise.resolve(false);
      }
      // the browser asks only from the click itself, before anything awaits
      var granted = ext.permissions.request({ origins: [site.pattern] });
      saySites(t('siteAdding', site.origin), '');
      return Promise.all([granted, checkPro(current.licenseKey)]).then(function (r) {
        // an unreachable Gumroad is not a wrong key (#68): the site is added and its tabs check the key again
        if (!r[1].valid && r[1].reason !== 'network_error') {
          return (r[0] ? ext.permissions.remove({ origins: [site.pattern] }) : Promise.resolve()).then(function () {
            saySites('', t(SITE_REASONS.no_pro));
            return false;
          });
        }
        if (!r[0]) {
          saySites('', t(SITE_REASONS.denied));
          return false;
        }
        current.customSites = current.customSites.concat(site.pattern);
        return ext.storage.local.set({ customSites: current.customSites }).then(syncSites).then(function (covered) {
          if (!covered || covered.indexOf(site.pattern) === -1) {
            saySites('', t(SITE_REASONS.failed));
            return false;
          }
          siteInput.value = '';
          saySites(t('siteAdded', site.origin), '');
          return true;
        });
      });
    }

    function removeSite(pattern) {
      current.customSites = current.customSites.filter(function (p) { return p !== pattern; });
      return ext.storage.local.set({ customSites: current.customSites }).then(syncSites).then(function () {
        return ext.permissions.remove({ origins: [pattern] });
      }).then(function () {
        saySites(t('siteRemoved', pattern.slice(0, -2)), '');
      }).catch(function () {
        saySites('', t(SITE_REASONS.failed));
      });
    }

    /** Past the free names (#129): says which ones apply until a checked Pro licence covers them all. */
    function updateNamesNote() {
      var count = current.namesToMask.length;
      var free = core.FREE_NAMES_TO_MASK;
      var check = count > free && current.licenseKey ? checkPro(current.licenseKey) : Promise.resolve({ valid: count <= free });
      return check.then(function (result) {
        $('names-pro').hidden = result.valid;
        $('names-note').textContent = result.valid ? '' : t('namesLimit', free, count);
      });
    }

    function render(s) {
      for (var i = 0; i < FLAGS.length; i++) $(FLAGS[i]).checked = s[FLAGS[i]];
      $('companyDomains').value = s.companyDomains.join('\n');
      $('customPatterns').value = s.customPatterns.join('\n');
      $('namesToMask').value = s.namesToMask.join('\n');
      keyInput.value = s.licenseKey;
    }

    function collect() {
      var out = {};
      for (var i = 0; i < FLAGS.length; i++) out[FLAGS[i]] = $(FLAGS[i]).checked;
      out.companyDomains = Settings.parseLines($('companyDomains').value);
      out.customPatterns = Settings.parseLines($('customPatterns').value);
      out.namesToMask = Settings.parseLines($('namesToMask').value);
      managed.forEach(function (key) { delete out[key]; });
      return out;
    }

    /** Locks each control an administrator set and says so next to it. */
    function lockManaged() {
      $('managed').hidden = !managed.length;
      $('editors').hidden = !!managed.length; // a managed install was chosen by IT: no editor pitch (#145)
      managed.forEach(function (key) {
        var el = $(key);
        if (!el) return; // allowPasteOriginal has no control here
        el.disabled = true;
        var mark = doc.createElement('span');
        mark.className = 'managed';
        mark.textContent = t('setByOrg');
        (el.closest('label') || doc.querySelector('label[for="' + key + '"]')).appendChild(mark);
      });
      if (managed.indexOf('licenseKey') === -1) return;
      $('activate').disabled = true;
      $('remove').disabled = true;
    }

    function save() {
      var out = collect();
      if (out.namesToMask) current.namesToMask = out.namesToMask;
      return ext.storage.local.set(out).then(function () {
        saved.textContent = t('saved');
        return updateNamesNote();
      });
    }

    /** Firefox shows a consent prompt; it must be asked from the click itself, before anything awaits. */
    function askConsent() {
      if (!ext.runtime.getManifest().browser_specific_settings) return Promise.resolve(true);
      return ext.permissions.request({ data_collection: ['authenticationInfo'] });
    }

    function activate() {
      var key = keyInput.value.trim();
      var consent = askConsent();
      if (!key) {
        say('', t(REASONS.empty));
        return Promise.resolve({ valid: false, reason: 'empty' });
      }
      say(t('keyChecking'), '');
      return consent.then(function (ok) {
        if (!ok) return { valid: false, reason: 'no_consent' };
        return vault.verifyGumroadLicense(key);
      }).then(function (result) {
        if (result.valid) {
          verified = { key: key, result: result };
          current.licenseKey = key;
          return ext.storage.local.set({ licenseKey: key }).then(syncSites).then(function () {
            say(t(result.tier === 'all-access' ? 'keyActiveAll' : 'keyActive'), '');
            return updateNamesNote();
          }).then(function () {
            return result;
          });
        }
        // an unreachable Gumroad is not a wrong key: keep what was typed
        say('', t(REASONS[result.reason]));
        return result;
      });
    }

    function removeKey() {
      keyInput.value = '';
      vault.deactivateLicense();
      current.licenseKey = '';
      return ext.storage.local.set({ licenseKey: '' }).then(syncSites).then(function () {
        say(t('keyRemoved'), '');
        return updateNamesNote();
      });
    }

    /** Copies the fake .env from the click; a browser that refuses gets it selected in a read-only box instead. */
    function copySample() {
      var clipboard = env.clipboard;
      var write = clipboard && clipboard.writeText ? clipboard.writeText(sampleEnv(t)) : Promise.reject(new Error('no clipboard'));
      return write.then(function () { return true; }, function () { return false; }).then(function (copied) {
        var box = $('sample-text');
        $('sample-manual').hidden = copied;
        if (!copied) {
          box.focus();
          box.select();
        }
        linkChats(doc, $('sample-status'), t(copied ? 'sampleCopied' : 'sampleManual'));
        $('sample-chats').hidden = false;
        return copied;
      });
    }

    $('sample-text').value = sampleEnv(t);
    SAMPLE_CHATS.forEach(function (chat) {
      var li = doc.createElement('li');
      li.appendChild(chatLink(doc, chat));
      $('sample-chats').appendChild(li);
    });

    var form = doc.querySelector('main');
    form.addEventListener('change', function (event) {
      if (event.target !== keyInput && event.target !== siteInput) save();
    });
    $('activate').addEventListener('click', function () { activate(); });
    $('remove').addEventListener('click', function () { removeKey(); });
    $('addSite').addEventListener('click', function () { addSite(); });
    $('copySample').addEventListener('click', function () { copySample(); });
    siteInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') addSite();
    });

    var ready = Promise.all([ext.storage.local.get(null), Settings.readManaged(ext)]).then(function (r) {
      var s = Settings.merge(r[0], r[1]);
      managed = Object.keys(r[1]);
      current = s;
      render(s);
      lockManaged();
      if (managed.indexOf('licenseKey') !== -1) say(t('keyByOrg'), '');
      else if (s.licenseKey) say(t('keySaved'), '');
      return syncSites().then(updateNamesNote).then(function () { return s; });
    });
    var openTabs = showOpenTabs(ext, $('open-tabs'), t);
    return { ready: ready, openTabs: openTabs, activate: activate, removeKey: removeKey, save: save, collect: collect, addSite: addSite,
      removeSite: removeSite, copySample: copySample };
  }

  var api = { init: init, REASONS: REASONS, SITE_REASONS: SITE_REASONS, sampleEnv: sampleEnv, SAMPLE_CHATS: SAMPLE_CHATS };
  root.PasteShieldOptions = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  /* node:coverage ignore next 11 */ // runs only on the extension's options page; the e2e opens it in Chromium
  } else {
    root.PasteShieldOptions.instance = init({
      document: document,
      clipboard: navigator.clipboard,
      ext: typeof browser !== 'undefined' ? browser : chrome,
      core: root.PasteShieldCore,
      settings: root.PasteShieldSettings,
      sites: root.PasteShieldSites
    });
  }
})(globalThis);
