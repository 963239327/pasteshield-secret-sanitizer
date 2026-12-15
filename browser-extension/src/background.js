/**
 * PasteShield browser extension background worker (#65): relays the content script's Gumroad licence check,
 * the extension's only network call, and opens the welcome page on first install.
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

  function onInstalled(ext, details) {
    if (details.reason !== 'install') return false;
    ext.runtime.openOptionsPage();
    return true;
  }

  function register(ext, fetchImpl) {
    ext.runtime.onMessage.addListener(function (message, _sender, sendResponse) {
      return handleMessage(ext, fetchImpl, message, sendResponse);
    });
    ext.runtime.onInstalled.addListener(function (details) { onInstalled(ext, details); });
    ext.action.onClicked.addListener(function () { ext.runtime.openOptionsPage(); });
  }

  var api = { VERIFY_URL: VERIFY_URL, MESSAGE: MESSAGE, handleMessage: handleMessage, onInstalled: onInstalled, register: register };
  root.PasteShieldBackground = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  /* node:coverage ignore next 3 */ // runs only in the extension's worker; the e2e loads it in Chromium
  } else {
    register(typeof browser !== 'undefined' ? browser : chrome, fetch.bind(root));
  }
})(globalThis);
