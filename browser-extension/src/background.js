/**
 * PasteShield browser extension background worker (#65): relays the content script's Gumroad licence check,
 * the extension's only network call, and on first install protects the AI chat tabs already open, then opens the
 * welcome page.
 */
(function (root) {
  'use strict';

  var VERIFY_URL = 'https://api.gumroad.com/v2/licenses/verify';
  var MESSAGE = 'pasteshield:gumroad-verify';

  /** Firefox asks for consent to send the licence key (data_collection_permissions); Chromium has no such step. */
  function consentGranted(ext) {
    var bss = ext.runtime.getManifest().browser_specific_settings;
    if (!bss) return Promise.resolve(true);
    return ext.permissions.contains({ data_collection: ['authenticationInfo'] });
  }

  function handleMessage(ext, fetchImpl, message, sendResponse) {
    if (!message || message.type !== MESSAGE) return false;
    // only the licence check is relayed, never an arbitrary request
    if (message.url !== VERIFY_URL || typeof message.body !== 'string') {
      sendResponse({ error: 'refused' });
      return false;
    }
    consentGranted(ext)
      .then(function (ok) {
        if (!ok) throw new Error('no consent');
        return fetchImpl(VERIFY_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: message.body
        });
      })
      .then(function (resp) { return resp.json(); })
      .then(function (data) { sendResponse({ data: data }); })
      .catch(function (err) { sendResponse({ error: String(err && err.message) }); });
    return true;
  }

  /**
   * Browsers load content scripts only into pages loaded after the install (#119), so a chat tab that was already open
   * would send its first paste unmasked. Inject the manifest's chat scripts into those tabs (page world first, as at
   * document_start) and keep { protected, failed } in session storage for the welcome page. A tab that refuses
   * (discarded, no host access) counts as failed; so does a browser that cannot list the tabs.
   */
  function protectOpenTabs(ext) {
    var list = ext.runtime.getManifest().content_scripts;
    var page = list.filter(function (cs) { return cs.world === 'MAIN'; })[0];
    var isolated = list.filter(function (cs) { return cs.world !== 'MAIN'; })[0];
    return ext.tabs.query({ url: isolated.matches }).then(function (tabs) {
      return Promise.all(tabs.map(function (tab) {
        var target = { tabId: tab.id };
        return ext.scripting.executeScript({ target: target, files: page.js, world: 'MAIN' })
          .then(function () { return ext.scripting.executeScript({ target: target, files: isolated.js }); })
          .then(function () { return true; }, function () { return false; });
      }));
    }, function () { return [false]; }).then(function (done) {
      var result = { protected: done.filter(Boolean).length, failed: done.filter(function (ok) { return !ok; }).length };
      return ext.storage.session.set({ openTabs: result }).then(function () { return result; }, function () { return result; });
    });
  }

  function onInstalled(ext, details) {
    if (details.reason !== 'install') return Promise.resolve(false);
    return protectOpenTabs(ext).then(function () {
      ext.runtime.openOptionsPage();
      return true;
    });
  }

  /** The user's own AI sites (#89): registered again when the browser starts, the extension updates or access is removed. */
  function resyncSites(ext, sites) {
    return sites.syncStored(ext).catch(function () { return []; });
  }

  function register(ext, fetchImpl, sites) {
    ext.runtime.onMessage.addListener(function (message, _sender, sendResponse) {
      return handleMessage(ext, fetchImpl, message, sendResponse);
    });
    ext.runtime.onInstalled.addListener(function (details) { return onInstalled(ext, details); });
    ext.action.onClicked.addListener(function () { ext.runtime.openOptionsPage(); });
    var resync = function () { resyncSites(ext, sites); };
    ext.runtime.onStartup.addListener(resync);
    ext.runtime.onInstalled.addListener(resync);
    ext.permissions.onRemoved.addListener(resync);
  }

  var api = { VERIFY_URL: VERIFY_URL, MESSAGE: MESSAGE, handleMessage: handleMessage, onInstalled: onInstalled, resyncSites: resyncSites,
    protectOpenTabs: protectOpenTabs, register: register };
  root.PasteShieldBackground = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  /* node:coverage ignore next 5 */ // runs only in the extension's worker; the e2e loads it in Chromium
  } else {
    // Chromium's service worker loads the sites helper here; Firefox lists it before this script
    if (!root.PasteShieldSites) importScripts('custom-sites.js');
    register(typeof browser !== 'undefined' ? browser : chrome, fetch.bind(root), root.PasteShieldSites);
  }
})(globalThis);
