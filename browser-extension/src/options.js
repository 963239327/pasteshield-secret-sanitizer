/**
 * PasteShield browser extension options page (#65): masking switches, Pro rules and the Gumroad licence.
 * The licence is checked here with the shared engine; each content script checks it again on load.
 */
(function (root) {
  'use strict';

  var FLAGS = ['enabled', 'revealReplies', 'restoreCopies', 'maskFiles', 'redactEmails', 'redactInternalIps', 'entropyDetection',
    'redactPersonalData', 'redactPhones'];
  var REASONS = {
    empty: 'Paste your licence key first.',
    invalid: 'Gumroad does not know this key for PasteShield Pro or CraftLeaf All-Access. Check that you copied all of it.',
    refunded: 'This purchase was refunded or disputed, so the key no longer unlocks Pro.',
    network_error: 'Could not reach api.gumroad.com. A company network may block it. Your key is kept; try again later. Free masking keeps working.',
    no_consent: 'Pro needs your permission to send the licence key to Gumroad for the check.'
  };

  function init(env) {
    var doc = env.document;
    var ext = env.ext;
    var core = env.core;
    var Settings = env.settings;
    var vault = core.createVault();
    var $ = function (id) { return doc.getElementById(id); };
    var keyInput = $('licenseKey');
    var status = $('license-status');
    var error = $('license-error');
    var saved = $('saved');

    function say(okText, errText) {
      status.textContent = okText;
      error.textContent = errText;
    }

    function render(s) {
      for (var i = 0; i < FLAGS.length; i++) $(FLAGS[i]).checked = s[FLAGS[i]];
      $('companyDomains').value = s.companyDomains.join('\n');
      $('customPatterns').value = s.customPatterns.join('\n');
      keyInput.value = s.licenseKey;
    }

    function collect() {
      var out = {};
      for (var i = 0; i < FLAGS.length; i++) out[FLAGS[i]] = $(FLAGS[i]).checked;
      out.companyDomains = Settings.parseLines($('companyDomains').value);
      out.customPatterns = Settings.parseLines($('customPatterns').value);
      return out;
    }

    function save() {
      return ext.storage.local.set(collect()).then(function () { saved.textContent = 'Saved.'; });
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
        say('', REASONS.empty);
        return Promise.resolve({ valid: false, reason: 'empty' });
      }
      say('Checking the key with Gumroad…', '');
      return consent.then(function (ok) {
        if (!ok) return { valid: false, reason: 'no_consent' };
        return vault.verifyGumroadLicense(key);
      }).then(function (result) {
        if (result.valid) {
          return ext.storage.local.set({ licenseKey: key }).then(function () {
            say(result.tier === 'all-access' ? 'CraftLeaf All-Access is active: Pro rules apply in every open AI chat tab.' :
              'PasteShield Pro is active: Pro rules apply in every open AI chat tab.', '');
            return result;
          });
        }
        // an unreachable Gumroad is not a wrong key: keep what was typed
        say('', REASONS[result.reason]);
        return result;
      });
    }

    function removeKey() {
      keyInput.value = '';
      vault.deactivateLicense();
      return ext.storage.local.set({ licenseKey: '' }).then(function () { say('Licence key removed.', ''); });
    }

    var form = doc.querySelector('main');
    form.addEventListener('change', function (event) {
      if (event.target !== keyInput) save();
    });
    $('activate').addEventListener('click', function () { activate(); });
    $('remove').addEventListener('click', function () { removeKey(); });

    var ready = ext.storage.local.get(null).then(function (raw) {
      var s = Settings.normalize(raw);
      render(s);
      if (s.licenseKey) say('A licence key is saved. Click Activate to check it again.', '');
      return s;
    });
    return { ready: ready, activate: activate, removeKey: removeKey, save: save, collect: collect };
  }

  var api = { init: init, REASONS: REASONS };
  root.PasteShieldOptions = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  /* node:coverage ignore next 9 */ // runs only on the extension's options page; the e2e opens it in Chromium
  } else {
    root.PasteShieldOptions.instance = init({
      document: document,
      ext: typeof browser !== 'undefined' ? browser : chrome,
      core: root.PasteShieldCore,
      settings: root.PasteShieldSettings
    });
  }
})(globalThis);
