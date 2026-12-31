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
    var t = Settings.t;
    var $ = function (id) { return doc.getElementById(id); };
    var tab = null;
    var site = { kind: 'other' };
    var current = Settings.normalize({});

    Settings.useLanguage(ext);
    Settings.localize(doc);

    function masked(n) { return n ? Settings.counted('popMasked', n) : t('popMaskedNone'); }

    function show(id, on) { $(id).hidden = !on; }

    /** The tab's own answer: { masked, on }, or null when no PasteShield script runs there yet. */
    function ping() {
      if (site.kind === 'other' || site.kind === 'open') return Promise.resolve(null);
      return ext.tabs.sendMessage(tab.id, { type: STATUS }).then(function (r) {
        return r && typeof r.masked === 'number' ? r : null;
      }, function () { return null; });
    }

    function render(status) {
      var head = t('popOther');
      var detail = '';
      if (site.kind === 'open') head = t('popOpen', site.host);
      else if (site.kind === 'needs_pro') head = t('popOwnNeedsPro', site.host);
      else if (site.kind !== 'other') {
        var covered = !status || status.covered;
        head = !current.enabled ? t('popOff') : covered ? t('popOn', site.host) : t('popOpen', site.host);
        // the switch is this popup's own; the tab only says whether its site is covered (#128)
        if (!current.enabled) detail = status ? masked(status.masked) : '';
        else detail = !status ? t('popReload') : covered ? masked(status.masked) : t('popNeedsPro');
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
        if (!r[0]) return t('popDenied');
        return ext.runtime.sendMessage({ type: ADD_SITE, pattern: pattern }).then(function (reply) {
          return reply && reply.added ? t('popAdded', origin) : t('popFailed');
        });
      }).catch(function () { return t('popFailed'); }).then(function (text) {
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

  var api = { init: init, classify: classify, STATUS: STATUS, ADD_SITE: ADD_SITE, PENDING: PENDING };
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
