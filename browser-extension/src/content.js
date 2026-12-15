/**
 * PasteShield browser extension content script (#65).
 *
 * - Paste into an AI chat input: the text goes through sanitizer-core.js (the same engine as the VS Code extension,
 *   CLI and MCP server); when it holds secrets, the page gets the masked text and a notice offers the original.
 * - Replies: placeholders this tab created show their real value inside a closed shadow root. The page's own DOM
 *   keeps the placeholder text, so the real value is never typed into the page or sent to the site.
 * - The vault lives in this tab's memory only. The single network call is the optional Gumroad licence check,
 *   relayed through the background worker, which holds the only host permission for api.gumroad.com.
 */
(function (root) {
  'use strict';

  var PLACEHOLDER_RE = /<[A-Z][A-Z0-9_]{1,40}_[1-9]\d*>/g;
  var VALUE_TAG = 'pasteshield-value';
  var NOTICE_TAG = 'pasteshield-notice';
  var SKIP_SELECTOR = 'script,style,noscript,textarea,input,select,[contenteditable=""],[contenteditable="true"],' +
    '[contenteditable="plaintext-only"],' + VALUE_TAG + ',' + NOTICE_TAG;
  var GUMROAD_MESSAGE = 'pasteshield:gumroad-verify';
  var NOTICE_MS = 15000;

  function isTextField(el) {
    if (el.tagName === 'TEXTAREA') return true;
    return el.tagName === 'INPUT' && /^(?:text|search|url|email|)$/i.test(el.getAttribute('type') || '');
  }

  function editableFrom(target) {
    for (var el = target; el && el.nodeType === 1; el = el.parentElement) {
      if (isTextField(el) || el.isContentEditable) return el;
    }
    return null;
  }

  /**
   * Starts PasteShield in one document. `env` = { core, settings, document, window, ext }:
   * `ext` is the WebExtension namespace (chrome / browser).
   */
  function start(env) {
    var core = env.core;
    var Settings = env.settings;
    var doc = env.document;
    var win = env.window;
    var ext = env.ext;
    var timers = win;
    var vault = core.createVault();
    var settings = Settings.normalize({});
    var ownEvents = new WeakSet();
    var lastPaste = null;
    var pending = [];
    var flushTimer = null;
    var hideTimer = null;
    var verifiedKey = '';
    var notice = buildNotice();

    function buildNotice() {
      var host = doc.createElement(NOTICE_TAG);
      // the notice holds no secret, so it stays open to tests and assistive tools; revealed values stay closed
      var shadow = host.attachShadow({ mode: 'open' });
      var style = doc.createElement('style');
      style.textContent =
        '.panel{position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:min(420px,calc(100vw - 32px));' +
        'box-sizing:border-box;padding:12px 14px;border-radius:10px;background:#0f172a;color:#f8fafc;' +
        'font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35)}' +
        '.panel[hidden]{display:none}.row{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}' +
        'button{font:inherit;min-height:32px;padding:4px 12px;border-radius:6px;border:1px solid #94a3b8;' +
        'background:#1e293b;color:#f8fafc;cursor:pointer}button.primary{background:#10b981;border-color:#10b981;color:#052e16}' +
        'button:focus-visible{outline:2px solid #fbbf24;outline-offset:2px}';
      var panel = doc.createElement('div');
      panel.className = 'panel';
      panel.hidden = true;
      var status = doc.createElement('div');
      status.setAttribute('role', 'status');
      var row = doc.createElement('div');
      row.className = 'row';
      var original = doc.createElement('button');
      original.type = 'button';
      original.className = 'primary';
      original.textContent = 'Paste original';
      var dismiss = doc.createElement('button');
      dismiss.type = 'button';
      dismiss.textContent = 'Dismiss';
      row.appendChild(original);
      row.appendChild(dismiss);
      panel.appendChild(status);
      panel.appendChild(row);
      shadow.appendChild(style);
      shadow.appendChild(panel);
      original.addEventListener('click', function () { pasteOriginal(); });
      dismiss.addEventListener('click', function () { hideNotice(); });
      return { host: host, panel: panel, status: status, original: original, dismiss: dismiss };
    }

    function showNotice(text) {
      if (!notice.host.isConnected) doc.documentElement.appendChild(notice.host);
      notice.panel.hidden = false;
      notice.status.textContent = '';
      // a live region announces a change, not text that arrives with it
      timers.setTimeout(function () { notice.status.textContent = text; }, 50);
      timers.clearTimeout(hideTimer);
      hideTimer = timers.setTimeout(hideNotice, NOTICE_MS);
    }

    function hideNotice() {
      timers.clearTimeout(hideTimer);
      notice.panel.hidden = true;
      notice.status.textContent = '';
    }

    /** Inserts text where the user pasted, through the page's own paste handling when it has one. */
    function insertText(target, text) {
      var data = new win.DataTransfer();
      data.setData('text/plain', text);
      // Gecko's constructor ignores clipboardData and fills the event's DataTransfer from dataType / data
      var synthetic = new win.ClipboardEvent('paste', {
        clipboardData: data, dataType: 'text/plain', data: text, bubbles: true, cancelable: true, composed: true
      });
      ownEvents.add(synthetic);
      target.dispatchEvent(synthetic);
      if (synthetic.defaultPrevented) return 'page';
      return typeInto(target, text);
    }

    /** Replaces the selection in `target` with `text` as typed input, so editors keep their state. */
    function typeInto(target, text) {
      target.focus();
      if (doc.execCommand('insertText', false, text)) return 'command';
      if (isTextField(target)) {
        target.setRangeText(text, target.selectionStart, target.selectionEnd, 'end');
      } else {
        var sel = win.getSelection();
        var range = sel.rangeCount ? sel.getRangeAt(0) : null;
        if (!range || !target.contains(range.startContainer)) {
          range = doc.createRange();
          range.selectNodeContents(target);
          range.collapse(false);
        }
        range.deleteContents();
        var node = doc.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      target.dispatchEvent(new win.Event('input', { bubbles: true }));
      return 'value';
    }

    function onPaste(event) {
      if (!settings.enabled || ownEvents.has(event)) return;
      var target = editableFrom(event.target);
      if (!target || !event.clipboardData) return;
      var text = event.clipboardData.getData('text/plain');
      if (!text) return;
      var result = vault.sanitize(text, Settings.toSanitizerOptions(settings));
      if (!result.changed) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      insertText(target, result.sanitizedText);
      lastPaste = { target: target, placeholders: result.placeholdersUsed.slice() };
      showNotice(Settings.describeMasking(result));
    }

    /** "Paste original": each placeholder of the last paste in the input becomes its real value again. */
    function pasteOriginal() {
      var paste = lastPaste;
      lastPaste = null;
      hideNotice();
      if (!paste || !paste.target.isConnected) return 0;
      var replaced = 0;
      for (var i = 0; i < paste.placeholders.length; i++) {
        var token = paste.placeholders[i];
        var secret = vault.restore(token).restoredText;
        while (selectToken(paste.target, token)) {
          typeInto(paste.target, secret);
          replaced += 1;
        }
      }
      return replaced;
    }

    function selectToken(target, token) {
      if (isTextField(target)) {
        var at = target.value.indexOf(token);
        if (at < 0) return false;
        target.focus();
        target.setSelectionRange(at, at + token.length);
        return true;
      }
      var walker = doc.createTreeWalker(target, 4);
      for (var node = walker.nextNode(); node; node = walker.nextNode()) {
        var idx = node.nodeValue.indexOf(token);
        if (idx < 0) continue;
        target.focus();
        var range = doc.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + token.length);
        var sel = win.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
      }
      return false;
    }

    function knownToken(token) {
      return vault.restore(token).restoredCount > 0;
    }

    /** Shows the real value of each known placeholder in text nodes under `node`; returns how many. */
    function reveal(node) {
      if (!settings.revealReplies || vault.size() === 0) return 0;
      var texts = [];
      if (node.nodeType === 3) {
        texts.push(node);
      } else {
        var walker = doc.createTreeWalker(node, 4);
        for (var t = walker.nextNode(); t; t = walker.nextNode()) texts.push(t);
      }
      var count = 0;
      for (var i = 0; i < texts.length; i++) count += revealText(texts[i]);
      return count;
    }

    function revealText(textNode) {
      var parent = textNode.parentElement;
      if (!parent || parent.closest(SKIP_SELECTOR)) return 0;
      var value = textNode.nodeValue;
      var matches = value.match(PLACEHOLDER_RE);
      if (!matches || !matches.some(knownToken)) return 0;
      var frag = doc.createDocumentFragment();
      var last = 0;
      var count = 0;
      value.replace(PLACEHOLDER_RE, function (token, offset) {
        if (!knownToken(token)) return token;
        if (offset > last) frag.appendChild(doc.createTextNode(value.slice(last, offset)));
        frag.appendChild(valueElement(token));
        last = offset + token.length;
        count += 1;
        return token;
      });
      if (last < value.length) frag.appendChild(doc.createTextNode(value.slice(last)));
      parent.replaceChild(frag, textNode);
      return count;
    }

    function valueElement(token) {
      var host = doc.createElement(VALUE_TAG);
      host.textContent = token;
      var shadow = host.attachShadow({ mode: 'closed' });
      var span = doc.createElement('span');
      span.textContent = vault.restore(token).restoredText;
      span.title = token + ' (shown by PasteShield on this device only)';
      span.style.cssText = 'background:rgba(16,185,129,.18);border-radius:3px;padding:0 2px;' +
        'box-shadow:inset 0 -1px 0 rgba(16,185,129,.7)';
      shadow.appendChild(span);
      return host;
    }

    function onMutations(records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === 'characterData') pending.push(r.target);
        for (var j = 0; j < r.addedNodes.length; j++) pending.push(r.addedNodes[j]);
      }
      // wait until a streamed reply pauses, so the page is not mid-render when a node is split
      timers.clearTimeout(flushTimer);
      flushTimer = timers.setTimeout(flush, 300);
    }

    function flush() {
      var nodes = pending;
      pending = [];
      var count = 0;
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].isConnected) count += reveal(nodes[i]);
      }
      return count;
    }

    /** The content script cannot reach api.gumroad.com itself; the core's fetch goes through the worker. */
    function relayFetch(url, init) {
      return ext.runtime.sendMessage({ type: GUMROAD_MESSAGE, url: url, body: init.body }).then(function (reply) {
        if (!reply || reply.error) throw new Error((reply && reply.error) || 'no reply');
        return { json: function () { return Promise.resolve(reply.data); } };
      });
    }

    function applySettings(raw) {
      settings = Settings.normalize(raw);
      if (!settings.licenseKey) {
        verifiedKey = '';
        vault.deactivateLicense();
        return Promise.resolve(false);
      }
      if (settings.licenseKey === verifiedKey) return Promise.resolve(vault.isPro());
      verifiedKey = settings.licenseKey;
      root.fetch = relayFetch;
      return vault.verifyGumroadLicense(settings.licenseKey).then(function () { return vault.isPro(); });
    }

    function loadSettings() {
      return ext.storage.local.get(null).then(applySettings);
    }

    win.addEventListener('paste', onPaste, true);
    var observer = new win.MutationObserver(onMutations);
    observer.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });
    ext.storage.onChanged.addListener(function (_changes, area) {
      if (area === 'local') loadSettings();
    });
    var ready = loadSettings();

    return {
      ready: ready,
      vault: vault,
      notice: notice,
      settings: function () { return settings; },
      reveal: reveal,
      flush: flush,
      pasteOriginal: pasteOriginal,
      typeInto: typeInto,
      applySettings: applySettings,
      relayFetch: relayFetch,
      stop: function () {
        win.removeEventListener('paste', onPaste, true);
        observer.disconnect();
        timers.clearTimeout(flushTimer);
        timers.clearTimeout(hideTimer);
      }
    };
  }

  var api = { start: start, editableFrom: editableFrom, GUMROAD_MESSAGE: GUMROAD_MESSAGE };
  root.PasteShieldContent = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  /* node:coverage ignore next 10 */ // runs only as a real content script; the e2e loads it in Chromium
  } else {
    // Firefox content scripts share their sandbox global, not `window`: read the engine from globalThis
    root.PasteShieldContent.instance = start({
      core: root.PasteShieldCore,
      settings: root.PasteShieldSettings,
      document: document,
      window: window,
      ext: typeof browser !== 'undefined' ? browser : chrome
    });
  }
})(globalThis);
