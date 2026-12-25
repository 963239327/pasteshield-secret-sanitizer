/**
 * PasteShield toolbar popup (#120): whether the current tab is protected and how many secrets it masked, the main
 * switch, and for a Pro user one click to protect the site they are on. It never sees a secret: the tab answers with
 * a count only.
 */
(function (root) {
  'use strict';

  var STATUS = 'pasteshield:status';
  var ADD_SITE = 'pasteshield:add-site';
  var PENDING = 'pendingSite';
  var TEXT = {
    other: 'PasteShield works on AI chat pages. Open one to see its status here.',
    off: 'Masking is off. Turn it on below.',
    reload: 'Reload this tab to protect it.',
    needsPro: 'PasteShield is off on this site: check your licence key in the settings.',
    denied: 'The browser did not give PasteShield access to this site, so nothing changed.',
    failed: 'The browser could not set PasteShield up on this site. Try again from the settings.'
  };

  function masked(n) {
    if (!n) return 'No secrets masked in this tab yet.';
    return n === 1 ? '1 secret masked in this tab.' : n + ' secrets masked in this tab.';
  }

  /**
   * Where a tab stands: 'other' (not a web page PasteShield can run on), 'built_in', 'custom' (the user's own site
   * with a licence key), 'needs_pro' (own site, no key) or 'open' (a site PasteShield does not cover yet).
   */
  function classify(url, settings, Sites) {
    var u;
    try {
      u = new URL(url);
    } catch (_e) {
      return { kind: 'other' };
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return { kind: 'other' };
    if (Sites.BUILT_IN_HOSTS.indexOf(u.hostname) !== -1) return { kind: 'built_in', host: u.hostname };
    var site = Sites.parse(u.href);
    if (site.error) return { kind: 'other' };
    var kind = settings.customSites.indexOf(site.pattern) === -1 ? 'open' : settings.licenseKey ? 'custom' : 'needs_pro';
    return { kind: kind, host: u.hostname, origin: site.origin, pattern: site.pattern };
  }

  function init(env) {
    var doc = env.document;
    var ext = env.ext;
    var Settings = env.settings;
    var Sites = env.sites;
    var $ = function (id) { return doc.getElementById(id); };
    var tab = null;
    var site = { kind: 'other' };
    var current = Settings.normalize({});

    function show(id, on) { $(id).hidden = !on; }

    /** The tab's own answer: { masked, on }, or null when no PasteShield script runs there yet. */
    function ping() {
      if (site.kind === 'other' || site.kind === 'open') return Promise.resolve(null);
      return ext.tabs.sendMessage(tab.id, { type: STATUS }).then(function (r) {
        return r && typeof r.masked === 'number' ? r : null;
      }, function () { return null; });
    }

    function render(status) {
      var head = TEXT.other;
      var detail = '';
      if (site.kind === 'open') head = 'Not protected on ' + site.host + '.';
      else if (site.kind === 'needs_pro') head = 'Off on ' + site.host + ': your own AI sites need Pro.';
      else if (site.kind !== 'other') {
        var covered = !status || status.covered;
        head = !current.enabled ? TEXT.off : covered ? 'Protected on ' + site.host + '.' : 'Not protected on ' + site.host + '.';
        // the switch is this popup's own; the tab only says whether its site is covered (#128)
        if (!current.enabled) detail = status ? masked(status.masked) : '';
        else detail = !status ? TEXT.reload : covered ? masked(status.masked) : TEXT.needsPro;
      }
      $('state').textContent = head;
      $('detail').textContent = detail;
      show('detail', !!detail);
      show('protect', site.kind === 'open' && !!current.licenseKey);
      show('pro', site.kind === 'needs_pro' || site.kind === 'open' && !current.licenseKey);
      return head;
    }

    function say(text) {
      $('detail').textContent = text;
      show('detail', true);
    }

    /**
     * The browser asks only from the click itself, so the request comes first. Chromium closes the popup when its
     * prompt opens: the background worker then adds the pending site on permissions.onAdded. While the popup stays
     * open (access granted before, Firefox), it asks the worker to do the same and shows the result.
     */
    function protect() {
      var pattern = site.pattern;
      var origin = site.origin;
      var pending = ext.storage.session.set({ [PENDING]: pattern });
      var granted = ext.permissions.request({ origins: [pattern] });
      show('protect', false);
      return Promise.all([granted, pending.catch(function () { return null; })]).then(function (r) {
        if (!r[0]) return TEXT.denied;
        return ext.runtime.sendMessage({ type: ADD_SITE, pattern: pattern }).then(function (reply) {
          return reply && reply.added ? 'PasteShield now protects ' + origin + '. Reload this tab if it shows no masking.' : TEXT.failed;
        });
      }).catch(function () { return TEXT.failed; }).then(function (text) {
        say(text);
        return text;
      });
    }

    function settingsPage() {
      ext.runtime.openOptionsPage();
    }

    $('enabled').addEventListener('change', function () {
      current.enabled = $('enabled').checked;
      ext.storage.local.set({ enabled: current.enabled });
      render(null);
      ping().then(render);
    });
    $('protect').addEventListener('click', function () { protect(); });
    $('haveKey').addEventListener('click', settingsPage);
    $('settings').addEventListener('click', settingsPage);

    var ready = Promise.all([
      ext.storage.local.get(null),
      Settings.readManaged(ext),
      ext.tabs.query({ active: true, currentWindow: true })
    ]).then(function (r) {
      current = Settings.merge(r[0], r[1]);
      tab = r[2][0] || null;
      site = classify(tab && tab.url, current, Sites);
      $('enabled').checked = current.enabled;
      // an administrator's switch (#109) is shown, never changed here
      $('enabled').disabled = typeof r[1].enabled === 'boolean';
      show('enabled-managed', $('enabled').disabled);
      return ping();
    }).then(render);

    return { ready: ready, protect: protect };
  }

  var api = { init: init, classify: classify, masked: masked, TEXT: TEXT, STATUS: STATUS, ADD_SITE: ADD_SITE, PENDING: PENDING };
  root.PasteShieldPopup = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  /* node:coverage ignore next 8 */ // runs only in the extension's toolbar popup; the e2e opens it in Chromium
  } else {
    root.PasteShieldPopup.instance = init({
      document: document,
      ext: typeof browser !== 'undefined' ? browser : chrome,
      settings: root.PasteShieldSettings,
      sites: root.PasteShieldSites
    });
  }
})(globalThis);
