/**
 * PasteShield browser extension, page world (#79): the chat's own Copy buttons write through navigator.clipboard.
 * This script (content_scripts "world": "MAIN", before the page's scripts) wraps Clipboard.prototype.writeText and
 * write. When the text holds a placeholder, it offers the text to the isolated content script in a cancelable
 * `pasteshield:copy` event; the content script restores the values of placeholders its tab created, writes the
 * clipboard itself and cancels the event. No real value ever enters the page's JavaScript world or DOM: the page
 * only learns whether PasteShield wrote the clipboard. Otherwise the page's original call runs unchanged.
 * It also gives masked copies in a file input their originals' folder paths (#149, keepPaths).
 */
(function (root) {
  'use strict';

  var COPY_EVENT = 'pasteshield:copy';
  var DONE_EVENT = 'pasteshield:copied';
  var PATHS_EVENT = 'pasteshield:paths';
  // sanitizer-core.js RESTORABLE_SOURCE, which this page script cannot load
  var HAS_PLACEHOLDER_RE = /\\<[A-Z](?:[A-Z0-9]|\\?_){1,40}\\?_[1-9]\d*\\>|<[A-Z](?:[A-Z0-9]|\\?_){1,40}\\?_[1-9]\d*>|&lt;[A-Z](?:[A-Z0-9]|\\?_){1,40}\\?_[1-9]\d*&gt;|%3[Cc][A-Z](?:[A-Z0-9]|\\?_){1,40}\\?_[1-9]\d*%3[Ee]|\\u003[Cc][A-Z](?:[A-Z0-9]|\\?_){1,40}\\?_[1-9]\d*\\u003[Ee]/;
  var WAIT_MS = 3000;

  function parse(detail) {
    try {
      var value = JSON.parse(detail);
      return value && typeof value === 'object' ? value : null;
    } catch (_e) {
      return null;
    }
  }

  /** Wraps the page's clipboard writes in `win`; returns false when the page has no Clipboard API. */
  function install(win, opts) {
    var waitMs = (opts && opts.waitMs) || WAIT_MS;
    var proto = win.Clipboard && win.Clipboard.prototype;
    if (!proto || typeof proto.writeText !== 'function') return false;
    var writeText = proto.writeText;
    var write = proto.write;
    var next = 0;

    /** Resolves true once the content script wrote `text` with real values; false if nobody took it. */
    function offer(text) {
      next += 1;
      var id = String(next);
      return new Promise(function (resolve) {
        var timer = null;
        function finish(ok) {
          win.removeEventListener(DONE_EVENT, onDone);
          win.clearTimeout(timer);
          resolve(ok);
        }
        function onDone(event) {
          var reply = parse(event.detail);
          if (reply && reply.id === id) finish(reply.ok === true);
        }
        win.addEventListener(DONE_EVENT, onDone);
        var event = new win.CustomEvent(COPY_EVENT, { detail: JSON.stringify({ id: id, text: text }), cancelable: true });
        if (win.dispatchEvent(event)) return finish(false);
        // a cancelled offer always gets an answer; the bound keeps a lost one from hanging the page's copy
        timer = win.setTimeout(function () { finish(false); }, waitMs);
      });
    }

    proto.writeText = function (data) {
      var self = this;
      var args = arguments;
      var text = String(data);
      if (!HAS_PLACEHOLDER_RE.test(text)) return writeText.apply(self, args);
      return offer(text).then(function (done) { return done ? undefined : writeText.apply(self, args); });
    };

    if (typeof write === 'function') {
      proto.write = function (items) {
        var self = this;
        var args = arguments;
        var item = items && items.length === 1 ? items[0] : null;
        if (!item || Array.prototype.indexOf.call(item.types, 'text/plain') < 0) return write.apply(self, args);
        return item.getType('text/plain').then(function (blob) { return blob.text(); }).then(function (text) {
          if (!HAS_PLACEHOLDER_RE.test(text)) return write.apply(self, args);
          // PasteShield writes plain text only, so no markup carries a real value
          return offer(text).then(function (done) { return done ? undefined : write.apply(self, args); });
        });
      };
    }
    return true;
  }

  /**
   * A file input's masked copies (#149): the File constructor cannot set webkitRelativePath, and a property the content
   * script defines lives in its own world only, so this world gives each copy its original's folder path.
   */
  function keepPaths(win) {
    win.addEventListener(PATHS_EVENT, function (event) {
      var files = event.target.files;
      var paths = parse(event.detail);
      if (!Array.isArray(paths) || !files) return;
      for (var i = 0; i < paths.length && i < files.length; i++) {
        if (typeof paths[i] !== 'string' || !paths[i]) continue;
        Object.defineProperty(files[i], 'webkitRelativePath', { value: paths[i], configurable: true, enumerable: true });
      }
    }, true);
  }

  var api = { install: install, keepPaths: keepPaths, COPY_EVENT: COPY_EVENT, DONE_EVENT: DONE_EVENT, PATHS_EVENT: PATHS_EVENT, parse: parse };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  /* node:coverage ignore next 4 */ // runs only in a chat page's own world; the e2e loads it in Chromium
  } else {
    install(root);
    keepPaths(root);
  }
})(globalThis);
