/**
 * PasteShield browser extension, Pro (#89): the user's own AI sites (a company AI portal, a self-hosted chat).
 * Each site is asked for on its own through optional host permissions, from a click on the options page, and gets
 * the same two content scripts as the built-in chats through scripting.registerContentScripts. The options page and
 * the background worker both load this file; the worker registers the scripts again when the browser starts.
 */
(function (root) {
  'use strict';

  var ISOLATED_ID = 'pasteshield-custom-sites';
  var PAGE_ID = 'pasteshield-custom-sites-page';
  var ISOLATED_JS = ['sanitizer-core.js', 'settings.js', 'content.js'];
  var PAGE_JS = ['page-clipboard.js'];
  // the chats the manifest already covers (pack-browser.test.js keeps this list equal to the manifest's)
  var BUILT_IN_HOSTS = ['chatgpt.com', 'chat.openai.com', 'claude.ai', 'gemini.google.com', 'copilot.microsoft.com',
    'copilot.com', 'www.perplexity.ai', 'chat.deepseek.com', 'grok.com', 'chat.mistral.ai'];

  /** A typed address as { origin, pattern }, or { error: 'empty' | 'invalid' | 'built_in' }. */
  function parse(input) {
    var text = String(input == null ? '' : input).trim();
    if (!text) return { error: 'empty' };
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text;
    var url;
    try {
      url = new URL(text);
    } catch (_e) {
      return { error: 'invalid' };
    }
    // match patterns take a plain host name: no wildcards, IPv6 literals or other schemes
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !/^[a-z0-9.-]+$/.test(url.hostname)) return { error: 'invalid' };
    if (BUILT_IN_HOSTS.indexOf(url.hostname) !== -1) return { error: 'built_in' };
    return { origin: url.protocol + '//' + url.host, pattern: url.protocol + '//' + url.hostname + '/*' };
  }

  /** The two registrations for `matches`, mirroring the manifest's content_scripts. */
  function scriptsFor(matches) {
    return [
      { id: ISOLATED_ID, matches: matches, js: ISOLATED_JS, runAt: 'document_end', persistAcrossSessions: true },
      { id: PAGE_ID, matches: matches, js: PAGE_JS, runAt: 'document_start', world: 'MAIN', persistAcrossSessions: true }
    ];
  }

  /**
   * Registers the content scripts for every site in `patterns` this browser still grants, replacing earlier
   * registrations; an empty list only unregisters. Resolves to the patterns now covered.
   */
  function sync(ext, patterns) {
    var list = (patterns || []).slice();
    return Promise.all(list.map(function (p) { return ext.permissions.contains({ origins: [p] }); })).then(function (flags) {
      var granted = list.filter(function (_p, i) { return flags[i]; });
      return ext.scripting.getRegisteredContentScripts({ ids: [ISOLATED_ID, PAGE_ID] }).then(function (existing) {
        var ids = existing.map(function (s) { return s.id; });
        return ids.length ? ext.scripting.unregisterContentScripts({ ids: ids }) : null;
      }).then(function () {
        return granted.length ? ext.scripting.registerContentScripts(scriptsFor(granted)) : null;
      }).then(function () { return granted; });
    });
  }

  /** The licence key an administrator set (#109), or '' without a policy or managed storage. */
  function managedKey(ext) {
    if (!ext.storage.managed) return Promise.resolve('');
    return ext.storage.managed.get('licenseKey').then(function (r) {
      return typeof r.licenseKey === 'string' ? r.licenseKey.trim() : '';
    }, function () { return ''; });
  }

  /** The background worker's resync: stored sites count only while a licence key is saved or managed. */
  function syncStored(ext) {
    return Promise.all([ext.storage.local.get(['customSites', 'licenseKey']), managedKey(ext)]).then(function (r) {
      var raw = r[0];
      var sites = Array.isArray(raw.customSites) ? raw.customSites.filter(function (p) { return !parse(p).error; }) : [];
      return sync(ext, raw.licenseKey || r[1] ? sites : []);
    });
  }

  var api = {
    ISOLATED_ID: ISOLATED_ID,
    PAGE_ID: PAGE_ID,
    ISOLATED_JS: ISOLATED_JS,
    PAGE_JS: PAGE_JS,
    BUILT_IN_HOSTS: BUILT_IN_HOSTS,
    parse: parse,
    scriptsFor: scriptsFor,
    sync: sync,
    syncStored: syncStored
  };
  root.PasteShieldSites = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
