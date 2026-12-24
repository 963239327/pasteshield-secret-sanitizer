/**
 * PasteShield browser extension background worker (#65): relays the content script's Gumroad licence check,
 * the extension's only network call, and on first install protects the AI chat tabs already open, then opens the
 * welcome page. It also adds the site a Pro user asked to protect from the toolbar popup (#120).
 */
(function (root) {
  'use strict';

  var VERIFY_URL = 'https://api.gumroad.com/v2/licenses/verify';
  var MESSAGE = 'pasteshield:gumroad-verify';
  // the toolbar popup's request to protect the current site (#120), and the session key it leaves for this worker
  var ADD_SITE = 'pasteshield:add-site';
  var PENDING = 'pendingSite';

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
    return inject(ext, isolated.matches, page.js, isolated.js).then(function (done) {
      var result = { protected: done.filter(Boolean).length, failed: done.filter(function (ok) { return !ok; }).length };
      return ext.storage.session.set({ openTabs: result }).then(function () { return result; }, function () { return result; });
    });
  }

  /** Runs the content scripts in the open tabs matching `matches`, page world first; one flag per tab ([false] without a tab list). */
  function inject(ext, matches, pageJs, isolatedJs) {
    return ext.tabs.query({ url: matches }).then(function (tabs) {
      return Promise.all(tabs.map(function (tab) {
        var target = { tabId: tab.id };
        return ext.scripting.executeScript({ target: target, files: pageJs, world: 'MAIN' })
          .then(function () { return ext.scripting.executeScript({ target: target, files: isolatedJs }); })
          .then(function () { return true; }, function () { return false; });
      }));
    }, function () { return [false]; });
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

  /**
   * The site a Pro user asked to protect from the toolbar popup (#120). Chromium closes the popup when the browser's
   * prompt opens, so the worker finishes the job: once access is granted, the site joins the user's own AI sites, its
   * scripts are registered and its open tabs get them now. Resolves true when it added the site.
   */
  function addPendingSite(ext, sites) {
    return ext.storage.session.get(PENDING).then(function (r) {
      var pattern = r[PENDING];
      if (!pattern) return false;
      return ext.storage.session.remove(PENDING).then(function () {
        return ext.permissions.contains({ origins: [pattern] });
      }).then(function (ok) {
        if (!ok) return false;
        return ext.storage.local.get(['customSites']).then(function (s) {
          var list = Array.isArray(s.customSites) ? s.customSites : [];
          return list.indexOf(pattern) === -1 ? ext.storage.local.set({ customSites: list.concat(pattern) }) : null;
        }).then(function () { return sites.syncStored(ext); }).then(function (covered) {
          if (covered.indexOf(pattern) === -1) return false;
          return inject(ext, [pattern], sites.PAGE_JS, sites.ISOLATED_JS).then(function () { return true; });
        });
      });
    }).catch(function () { return false; });
  }

  /** One registration change at a time: parallel syncs race between unregistering and registering the same ids. */
  function queue() {
    var last = Promise.resolve();
    return function (fn) {
      last = last.then(fn, fn);
      return last;
    };
  }

  function register(ext, fetchImpl, sites) {
    var serial = queue();
    ext.runtime.onMessage.addListener(function (message, _sender, sendResponse) {
      if (message && message.type === ADD_SITE) {
        // the popup, when it is still open: report whether its site is in the list now, whoever added it
        serial(function () { return addPendingSite(ext, sites); }).then(function () {
          return ext.storage.local.get(['customSites']);
        }).then(function (s) {
          sendResponse({ added: Array.isArray(s.customSites) && s.customSites.indexOf(message.pattern) !== -1 });
        }, function () { sendResponse({ added: false }); });
        return true;
      }
      return handleMessage(ext, fetchImpl, message, sendResponse);
    });
    ext.runtime.onInstalled.addListener(function (details) { return onInstalled(ext, details); });
    // the toolbar button opens popup.html (#120); the settings are one click from there
    var resync = function () { return serial(function () { return resyncSites(ext, sites); }); };
    ext.runtime.onStartup.addListener(resync);
    ext.runtime.onInstalled.addListener(resync);
    ext.permissions.onRemoved.addListener(resync);
    ext.permissions.onAdded.addListener(function () { return serial(function () { return addPendingSite(ext, sites); }); });
  }

  var api = { VERIFY_URL: VERIFY_URL, MESSAGE: MESSAGE, handleMessage: handleMessage, onInstalled: onInstalled, resyncSites: resyncSites,
    protectOpenTabs: protectOpenTabs, addPendingSite: addPendingSite, queue: queue, register: register, ADD_SITE: ADD_SITE, PENDING: PENDING };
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
