/**
 * PasteShield browser extension content script (#65).
 *
 * - Paste into an AI chat input: the text goes through sanitizer-core.js (the same engine as the VS Code extension,
 *   CLI and MCP server); when it holds secrets, the page gets the masked text and a notice offers the original.
 * - Replies: placeholders this tab created show their real value in an overlay the extension owns (one closed shadow
 *   root under <html>), drawn over the placeholder's on-screen position. The page's DOM is never changed (#69: React
 *   and other frameworks own those nodes), so the real value is never typed into the page or sent to the site.
 * - Copy (#79): copying or cutting a selection that holds this tab's placeholders puts the real values on the
 *   clipboard as plain text; the chat's own Copy buttons reach us from page-clipboard.js (page world), and this script
 *   writes the clipboard itself, so the real value never enters the page's world.
 * - Drop, attach and paste files (#80, #85): dropped text is masked like a paste; dropped, attached or pasted text files
 *   up to 5 MB (files without a type, such as credentials or id_rsa, when they read as text: #84) reach the page as
 *   masked copies of the same name, type and folder path (#149). Images, PDFs and other binary files go as they are;
 *   a text file over 5 MB, too large to check, is held until the user picks "Attach unchecked" (#148). A browser
 *   whose paste events cannot carry files has a pasted text file stopped, never sent unmasked.
 * - The vault lives in this tab's memory only. The single network call is the optional Gumroad licence check,
 *   relayed through the background worker, which holds the only host permission for api.gumroad.com.
 */
(function (root) {
  'use strict';

  var PLACEHOLDER_RE = /<[A-Z][A-Z0-9_]{1,40}_[1-9]\d*>/g;
  var OVERLAY_TAG = 'pasteshield-overlay';
  var NOTICE_TAG = 'pasteshield-notice';
  var OWN_SELECTOR = OVERLAY_TAG + ',' + NOTICE_TAG;
  var SKIP_SELECTOR = 'script,style,noscript,textarea,input,select,[contenteditable=""],[contenteditable="true"],' +
    '[contenteditable="plaintext-only"],' + OWN_SELECTOR;
  // a placeholder split by a syntax highlighter is matched across the inline pieces of its block (#66)
  var BLOCK_SELECTOR = 'p,li,td,th,dd,dt,h1,h2,h3,h4,h5,h6,blockquote,div,section,article,main,body';
  var GUMROAD_MESSAGE = 'pasteshield:gumroad-verify';
  var STATUS_MESSAGE = 'pasteshield:status';
  var COPY_EVENT = 'pasteshield:copy';
  var DONE_EVENT = 'pasteshield:copied';
  var PATHS_EVENT = 'pasteshield:paths';
  var NOTICE_MS = 15000;
  var NOTICE_GAP = 16;
  // buttons that send a chat message (#95): submit buttons and the chat sites' labelled Send buttons; Perplexity's
  // is <button type="button" aria-label="Submit"> (#105)
  var SEND_SELECTOR = 'button[type="submit"],button[aria-label*="send" i],button[aria-label*="submit" i],' +
    'button[data-testid*="send" i],[role="button"][aria-label*="send" i],[role="button"][aria-label*="submit" i]';
  var LICENCE_WAIT_MS = 4000;
  // a number in extension storage, never values or sites: the rating ask comes once, after this many masks (#108)
  var RATING_KEYS = ['maskCount', 'ratingAsked'];
  var FILE_LIMIT = 5 * 1024 * 1024;
  var HEAD_BYTES = 64 * 1024;
  var TEXT_TYPE_RE = /^text\/|^application\/(?:json|xml|x-yaml|yaml|toml|x-sh|javascript|sql|x-ndjson)\b/;
  var TEXT_NAME_RE = new RegExp('^\\.env(?:[.\\w-]*)$|\\.(?:env|log|txt|md|json|jsonl|ya?ml|toml|ini|conf|cfg|properties|' +
    'xml|csv|sql|sh|bash|zsh|ps1|har|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|cs|php|c|h|cpp|swift|tf|tfvars|pem|key|pub|' +
    'tfstate|tfstate\\.backup|dockerconfigjson)$|^(?:credentials|config|kubeconfig|dockerfile|id_(?:rsa|ed25519|ecdsa|dsa)|' +
    '\\.(?:npmrc|pypirc|netrc|git-credentials|pgpass|htpasswd|dockercfg))$', 'i');
  // browsers give files they cannot name (credentials, id_rsa, …) no type or a generic one: their contents decide (#84)
  var UNKNOWN_TYPE_RE = /^(?:application\/octet-stream)?$/;

  function knownText(file) {
    return TEXT_NAME_RE.test(file.name) || TEXT_TYPE_RE.test(file.type);
  }

  /** Files small enough to mask on the page's main thread (#47, #52, #61) that are or may be text; the rest go as they are. */
  function textLike(file) {
    return file.size <= FILE_LIMIT && (knownText(file) || UNKNOWN_TYPE_RE.test(file.type));
  }

  /** A file too large to check that is or may be text (#148): never handed on unread without the user's say. */
  function tooLarge(file) {
    return file.size > FILE_LIMIT && (knownText(file) || UNKNOWN_TYPE_RE.test(file.type));
  }

  /** Whether a large file is text: by name or type, else by its first 64 KB (`nohup.out`, `app.log.1`). Unreadable counts as text. */
  function readsAsText(file) {
    if (knownText(file)) return Promise.resolve(true);
    return file.slice(0, HEAD_BYTES).arrayBuffer().then(function (head) {
      var bytes = new Uint8Array(head);
      if (bytes.indexOf(0) !== -1) return false;
      try {
        // stream: the cut may fall inside a character
        new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
        return true;
      } catch (_e) {
        return false;
      }
    }).then(null, function () { return true; });
  }

  function screened(file) {
    return textLike(file) || tooLarge(file);
  }

  function fileName(file) {
    return file.name;
  }

  function isFileInput(el) {
    return Boolean(el) && el.tagName === 'INPUT' && el.type === 'file';
  }

  function isTextField(el) {
    if (el.tagName === 'TEXTAREA') return true;
    return el.tagName === 'INPUT' && /^(?:text|search|url|email|)$/i.test(el.getAttribute('type') || '');
  }

  /** The whole editor `target` is in: the text field, or the outermost contenteditable (#95). */
  function composerFrom(target) {
    var el = editableFrom(target);
    while (el && !isTextField(el) && el.parentElement && el.parentElement.isContentEditable) el = el.parentElement;
    return el;
  }

  function parseDetail(detail) {
    try {
      var value = JSON.parse(detail);
      return value && typeof value === 'object' ? value : null;
    } catch (_e) {
      return null;
    }
  }

  function editableFrom(target) {
    for (var el = target; el && el.nodeType === 1; el = el.parentElement) {
      if (isTextField(el) || el.isContentEditable) return el;
    }
    return null;
  }

  /**
   * Six random digits per page load: the chat may still hold placeholders of an earlier load, of another chat or of
   * history that loads later, and a new secret must never get one of their names (#175).
   */
  function randomFirstNumber() {
    return 100000 + Math.floor(Math.random() * 900000);
  }

  /**
   * Starts PasteShield in one document. `env` = { core, settings, document, window, ext, firstNumber }:
   * `ext` is the WebExtension namespace (chrome / browser), `firstNumber` overrides the random first placeholder number.
   */
  function start(env) {
    var core = env.core;
    var Settings = env.settings;
    var doc = env.document;
    var win = env.window;
    // Gecko keeps who added each DataTransfer item and hides a content script's items from the page: transfers the page
    // reads are made through the page's own window (Firefox's wrappedJSObject), so their items are the page's
    var pageWin = win.wrappedJSObject || win;
    var ext = env.ext;
    var timers = win;
    var vault = core.createVault({ firstNumber: env.firstNumber || randomFirstNumber() });
    Settings.useLanguage(ext);
    var settings = Settings.normalize({});
    var ownEvents = new WeakSet();
    // masked copy -> its original's webkitRelativePath, which the File constructor cannot set (#149)
    var relativePaths = new WeakMap();
    var redispatching = false;
    var lastPaste = null;
    var pending = [];
    var flushTimer = null;
    var hideTimer = null;
    var noticeFocus = false;
    var noticePointer = false;
    var noticeTarget = null;
    var verifiedKey = '';
    var licenceUnchecked = false;
    var siteNoticeShown = false;
    var shown = [];
    var layoutFrame = null;
    var overlay = null;
    var held = null;
    var restoreAction = null;
    var lastComposer = null;
    var ratingDone = false;
    // placeholders whose real value the user put back with Paste, Drop or Keep original: the next send keeps them (#103)
    var kept = [];
    var notice = buildNotice();

    function buildNotice() {
      var host = doc.createElement(NOTICE_TAG);
      // the notice holds no secret, so it stays open to tests and assistive tools; revealed values stay closed
      var shadow = host.attachShadow({ mode: 'open' });
      var style = doc.createElement('style');
      style.textContent =
        '.panel{position:fixed;top:16px;right:16px;z-index:2147483647;max-width:min(420px,calc(100vw - 32px));' +
        'box-sizing:border-box;padding:12px 14px;border-radius:10px;background:#0f172a;color:#f8fafc;' +
        'font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35)}' +
        '.panel[hidden]{display:none}.row{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}' +
        'button{font:inherit;min-height:32px;padding:4px 12px;border-radius:6px;border:1px solid #94a3b8;' +
        'background:#1e293b;color:#f8fafc;cursor:pointer}button.primary{background:#10b981;border-color:#10b981;color:#052e16}' +
        'button:focus-visible,a:focus-visible{outline:2px solid #fbbf24;outline-offset:2px}' +
        '.rate{display:block;margin-top:6px;color:#6ee7b7}.rate[hidden]{display:none}';
      var panel = doc.createElement('div');
      panel.className = 'panel';
      panel.hidden = true;
      panel.lang = Settings.t('htmlLang');
      var status = doc.createElement('div');
      status.setAttribute('role', 'status');
      var rate = doc.createElement('a');
      rate.className = 'rate';
      rate.hidden = true;
      rate.target = '_blank';
      rate.rel = 'noopener noreferrer';
      rate.textContent = Settings.t('rate');
      var row = doc.createElement('div');
      row.className = 'row';
      var original = doc.createElement('button');
      original.type = 'button';
      original.className = 'primary';
      original.textContent = Settings.t('pasteOriginal');
      var dismiss = doc.createElement('button');
      dismiss.type = 'button';
      dismiss.textContent = Settings.t('dismiss');
      row.appendChild(original);
      row.appendChild(dismiss);
      panel.appendChild(status);
      panel.appendChild(rate);
      panel.appendChild(row);
      shadow.appendChild(style);
      shadow.appendChild(panel);
      original.addEventListener('click', function () { restoreAction(); });
      dismiss.addEventListener('click', function () { hideNotice(); });
      rate.addEventListener('click', function () { rate.hidden = true; });
      // the notice never times out while it is focused or under the pointer (#67, WCAG 2.2.1)
      panel.addEventListener('focusin', function () { noticeFocus = true; scheduleHide(); });
      panel.addEventListener('focusout', function (e) {
        if (e.relatedTarget && panel.contains(e.relatedTarget)) return;
        noticeFocus = false;
        scheduleHide();
      });
      panel.addEventListener('pointerenter', function () { noticePointer = true; scheduleHide(); });
      panel.addEventListener('pointerleave', function () { noticePointer = false; scheduleHide(); });
      panel.addEventListener('keydown', function (e) { if (e.key === 'Escape') hideNotice(); });
      return { host: host, panel: panel, status: status, rate: rate, original: original, dismiss: dismiss };
    }

    /** `restore` backs the notice's primary button (Paste / Drop / Attach original, `label`); null hides it. */
    function showNotice(text, target, restore, label) {
      if (!notice.host.isConnected) doc.documentElement.appendChild(notice.host);
      noticeTarget = target;
      restoreAction = restore || pasteOriginal;
      notice.original.textContent = label || Settings.t('pasteOriginal');
      // an administrator may require that secrets always go masked (#109)
      notice.original.hidden = !restore || !settings.allowPasteOriginal;
      notice.rate.hidden = true;
      notice.panel.hidden = false;
      notice.status.textContent = '';
      placeNotice();
      // a live region announces a change, not text that arrives with it
      timers.setTimeout(function () {
        notice.status.textContent = text;
        placeNotice();
      }, 50);
      scheduleHide();
    }

    /** A notice for masked text or files; the 5th one in this browser also asks once for a store rating (#108). */
    function showMasked(text, target, restore, label) {
      showNotice(text, target, restore, label);
      var url = Settings.ratingUrl(ext.runtime.id);
      if (!url || ratingDone) return null;
      return ext.storage.local.get(RATING_KEYS).then(function (stored) {
        if (stored.ratingAsked) {
          ratingDone = true;
          return null;
        }
        var count = (Number(stored.maskCount) || 0) + 1;
        if (count < Settings.RATING_AFTER) return ext.storage.local.set({ maskCount: count });
        ratingDone = true;
        notice.rate.href = url;
        notice.rate.hidden = false;
        placeNotice();
        return ext.storage.local.set({ maskCount: count, ratingAsked: true });
      });
    }

    /** The on-screen box of `el`, or null when it is gone, has no size or lies outside the window. */
    function visibleRect(el) {
      if (!el || !el.isConnected) return null;
      var r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom <= 0 || r.top >= win.innerHeight) return null;
      return r;
    }

    // Chat sites put the composer and its Send button at the bottom right, where a fixed notice would swallow the next
    // click (#97): the notice goes just above the input the user pasted into and its nearest Send button, else below
    // them, else at the top; with no input on screen it stays at the top right.
    function placeNotice() {
      var style = notice.panel.style;
      style.top = style.bottom = style.left = style.right = '';
      var area = visibleRect(noticeTarget) || visibleRect(lastComposer);
      if (!area) return;
      var top = area.top;
      var bottom = area.bottom;
      var left = area.left;
      var near = null;
      Array.prototype.forEach.call(doc.querySelectorAll(SEND_SELECTOR), function (button) {
        var r = visibleRect(button);
        if (!r) return;
        var gap = Math.max(0, r.top - area.bottom, area.top - r.bottom) + Math.max(0, r.left - area.right, area.left - r.right);
        if (!near || gap < near.gap) near = { gap: gap, rect: r };
      });
      if (near) {
        top = Math.min(top, near.rect.top);
        bottom = Math.max(bottom, near.rect.bottom);
        left = Math.min(left, near.rect.left);
      }
      var box = notice.panel.getBoundingClientRect();
      var height = win.innerHeight;
      style.left = Math.max(NOTICE_GAP, Math.min(left, win.innerWidth - box.width - NOTICE_GAP)) + 'px';
      style.right = 'auto';
      if (top >= box.height + 2 * NOTICE_GAP) {
        style.top = 'auto';
        style.bottom = (height - top + NOTICE_GAP) + 'px';
      } else if (height - bottom >= box.height + 2 * NOTICE_GAP) {
        style.top = (bottom + NOTICE_GAP) + 'px';
      }
    }

    function scheduleHide() {
      timers.clearTimeout(hideTimer);
      if (!noticeFocus && !noticePointer) hideTimer = timers.setTimeout(hideNotice, NOTICE_MS);
    }

    function hideNotice() {
      timers.clearTimeout(hideTimer);
      var hadFocus = noticeFocus;
      noticeFocus = false;
      noticePointer = false;
      notice.panel.hidden = true;
      notice.status.textContent = '';
      // focus inside a hidden panel would fall to <body>: give it back to the input the user pasted into
      if (hadFocus && noticeTarget && noticeTarget.isConnected) noticeTarget.focus();
      // the values it covered show again (#169)
      scheduleLayout();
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

    /** On the user's own AI sites (#89) PasteShield works only with Pro; an unreachable Gumroad decides nothing (#68). */
    function siteOff() {
      return Settings.isCustomSite(settings, win.location.href) && !vault.isPro() && !licenceUnchecked;
    }

    function onPaste(event) {
      if (!settings.enabled || redispatching || ownEvents.has(event) || !event.clipboardData) return null;
      if (siteOff()) {
        if (!siteNoticeShown) showNotice(Settings.describeSiteNeedsPro(), editableFrom(event.target), null);
        siteNoticeShown = true;
        return null;
      }
      // a file copied in Finder or Explorer and pasted: chats attach it, so it is masked like a drop (#85)
      var files = masksDrops() ? Array.prototype.slice.call(event.clipboardData.files || []) : [];
      if (files.some(screened)) return pasteFiles(event, files);
      var target = editableFrom(event.target);
      if (!target) return null;
      var text = event.clipboardData.getData('text/plain');
      if (!text) return null;
      if (licenceUnchecked && hasProRules()) {
        // the last licence check never reached Gumroad: hold the paste and check again before Pro rules decide (#68)
        event.preventDefault();
        event.stopImmediatePropagation();
        held = waitAtMost(checkLicence(settings.licenseKey), LICENCE_WAIT_MS).then(function () {
          finishPaste(target, text, null);
        });
        return null;
      }
      finishPaste(target, text, event);
      return null;
    }

    /** Masks and inserts `text`; `event` is null for a held paste, which must be inserted either way. */
    function finishPaste(target, text, event) {
      var result = vault.sanitize(text, Settings.toSanitizerOptions(settings));
      var gated = licenceUnchecked && result.proGatedCustomRules > 0;
      if (!result.changed) {
        if (!event) insertText(target, text);
        if (gated) showNotice(Settings.describeMasking(result, { licenceUnchecked: true }), target, null);
        return;
      }
      if (event) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      insertText(target, result.sanitizedText);
      lastPaste = { target: target, placeholders: result.placeholdersUsed.slice() };
      showMasked(Settings.describeMasking(result, { licenceUnchecked: gated }), target, pasteOriginal);
    }

    function composerText(el) {
      return isTextField(el) ? el.value : el.innerText;
    }

    function selectAll(el) {
      el.focus();
      if (isTextField(el)) return el.select();
      var range = doc.createRange();
      range.selectNodeContents(el);
      var sel = win.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return undefined;
    }

    /**
     * Typed text is checked when it is sent (#95): a send with secrets is stopped, the composer gets the masked text
     * and the next send goes out. `how` names that next send in the notice ('enter' or 'click').
     */
    function guardSend(event, composer, how) {
      if (!settings.enabled || !settings.checkTyped || !composer || siteOff()) return;
      var text = composerText(composer);
      if (!text) return;
      var values = kept.map(function (token) { return vault.restore(token).restoredText; });
      var checked = text;
      kept.forEach(function (token, i) { checked = checked.split(values[i]).join(token); });
      var result = vault.sanitize(checked, Settings.toSanitizerOptions(settings));
      if (!result.changed) {
        // one send: its click, Enter and form submit all see the same choice, a later send is checked again
        if (kept.length) timers.setTimeout(function () { kept = []; }, 0);
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      var masked = result.sanitizedText;
      kept.forEach(function (token, i) { masked = masked.split(token).join(values[i]); });
      selectAll(composer);
      insertText(composer, masked);
      lastPaste = { target: composer, placeholders: result.placeholdersUsed.slice() };
      showMasked(Settings.describeSendMasking(result, how), composer, function () {
        pasteOriginal();
        showNotice(Settings.describeSendOriginal(how), composer, null);
      }, Settings.t('keepOriginal'));
    }

    function onKeyDown(event) {
      // Shift+Enter is a new line; Enter that ends an IME composition (keyCode 229) picks a word
      if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.isComposing || event.keyCode === 229) return;
      guardSend(event, composerFrom(event.target), 'enter');
    }

    function onFocusIn(event) {
      var composer = composerFrom(event.target);
      if (composer) lastComposer = composer;
    }

    /** The composers inside `el`, the ones holding text first. */
    function composersIn(el) {
      var found = [];
      Array.prototype.forEach.call(el.querySelectorAll('textarea,input,[contenteditable]'), function (node) {
        var composer = composerFrom(node);
        if (composer && found.indexOf(composer) < 0) found.push(composer);
      });
      return found.filter(composerText).concat(found.filter(function (c) { return !composerText(c); }));
    }

    /**
     * The composer a Send button or form sends (#102): the nearest one around it, the last focused one first. Focus
     * alone misses a composer the page focused before this script ran, and it may be a search box elsewhere.
     */
    function composerFor(el) {
      var last = lastComposer && lastComposer.isConnected ? lastComposer : null;
      for (; el; el = el.parentElement) {
        if (last && el.contains(last)) return last;
        var found = composersIn(el);
        if (found.length) return found[0];
      }
      return null;
    }

    function onSendClick(event) {
      var button = event.target.closest ? event.target.closest(SEND_SELECTOR) : null;
      if (button) guardSend(event, composerFor(button.parentElement), 'click');
    }

    function onSubmit(event) {
      var form = event.target;
      if (form.nodeType !== 1) return;
      var last = lastComposer && lastComposer.isConnected && form.contains(lastComposer) ? lastComposer : null;
      guardSend(event, last || composersIn(form)[0], 'click');
    }

    function copyRestores() {
      return settings.restoreCopies && vault.size() > 0;
    }

    /** A page cannot fake a user gesture: without one, the page asked for real values on its own. */
    function userGesture() {
      var activation = win.navigator.userActivation;
      return !activation || activation.isActive;
    }

    function selectedText(target) {
      if (isTextField(target)) return target.value.slice(target.selectionStart, target.selectionEnd);
      return String(win.getSelection());
    }

    function noticeCopied(count) {
      showNotice(Settings.describeCopy(count), null, null);
    }

    /** Copy or cut of a selection with this tab's placeholders: the clipboard gets the real values as plain text. */
    function onCopy(event) {
      // a script-made copy event carries a DataTransfer the page can read back
      if (!event.isTrusted || !event.clipboardData || !copyRestores()) return;
      var result = vault.restore(selectedText(event.target));
      if (!result.restoredCount) return;
      event.clipboardData.setData('text/plain', result.restoredText);
      event.preventDefault();
      // later listeners could read the clipboard data back during the event
      event.stopImmediatePropagation();
      var editable = event.type === 'cut' ? editableFrom(event.target) : null;
      if (editable && !doc.execCommand('delete', false)) typeInto(editable, '');
      noticeCopied(result.restoredCount);
    }

    /** The chat's Copy button (page-clipboard.js): restore, write the clipboard here, tell the page only ok or not. */
    function onPageCopy(event) {
      var offer = parseDetail(event.detail);
      if (!offer || typeof offer.text !== 'string' || !copyRestores() || !userGesture()) return null;
      var result = vault.restore(offer.text);
      if (!result.restoredCount) return null;
      event.preventDefault();
      var answer = function (ok) {
        win.dispatchEvent(new win.CustomEvent(DONE_EVENT, { detail: JSON.stringify({ id: offer.id, ok: ok }) }));
        if (ok) noticeCopied(result.restoredCount);
        return ok;
      };
      return win.navigator.clipboard.writeText(result.restoredText).then(function () { return answer(true); },
        function () { return answer(false); });
    }

    function masksDrops() {
      return settings.enabled && settings.maskFiles && !siteOff();
    }

    /** A masked copy of a text file that holds secrets, else null (binary, too large, unreadable or clean). */
    function maskFile(file) {
      if (!textLike(file)) return Promise.resolve(null);
      return file.text().then(function (text) {
        if (text.indexOf('\u0000') !== -1) return null;
        // a file of unknown type that is not valid UTF-8 is binary: a masked copy would corrupt it
        if (!knownText(file) && text.indexOf('\uFFFD') !== -1) return null;
        var result = vault.sanitize(text, Settings.toSanitizerOptions(settings));
        if (!result.changed) return null;
        var copy = new win.File([result.sanitizedText], file.name, { type: file.type, lastModified: file.lastModified });
        if (file.webkitRelativePath) relativePaths.set(copy, file.webkitRelativePath);
        return { file: copy, count: result.totalRedactions };
      }, function () { return null; });
    }

    function transferOf(files) {
      var data = new pageWin.DataTransfer();
      files.forEach(function (file) { data.items.add(file); });
      return data;
    }

    /** `files` with each text file that holds secrets replaced by its masked copy; null when none does. */
    function maskFiles(files) {
      return Promise.all(files.map(maskFile)).then(function (masked) {
        var total = 0;
        var names = [];
        var out = files.map(function (file, i) {
          if (!masked[i]) return file;
          total += masked[i].count;
          names.push(file.name);
          return masked[i].file;
        });
        return total ? { data: transferOf(out), files: out, total: total, names: names } : null;
      });
    }

    /** A file input's `files`; masked copies get their originals' folder paths from page-clipboard.js (#149). */
    function setInputFiles(input, files) {
      input.files = transferOf(files).files;
      var paths = files.map(function (file) { return relativePaths.get(file) || ''; });
      if (paths.some(Boolean)) input.dispatchEvent(new win.CustomEvent(PATHS_EVENT, { detail: JSON.stringify(paths) }));
    }

    /** Files that hold a text file too large to check wait for "Attach unchecked", which runs `attach` (#148); false when none does. */
    function holdTooLarge(files, target, attach) {
      var large = files.filter(tooLarge);
      return Promise.all(large.map(readsAsText)).then(function (text) {
        var held = large.filter(function (_file, i) { return text[i]; });
        return held.length > 0 && maskFiles(files).then(function (masked) {
          var out = masked ? masked.files : files;
          showNotice(Settings.describeTooLarge(held.map(fileName), masked ? masked.total : 0), target, function () {
            hideNotice();
            attach(out);
          }, Settings.t('attachUnchecked'));
          return true;
        });
      });
    }

    /** Hands the page our own drop with `data`; true when the page took it. */
    function redispatchDrop(target, data, point) {
      var copy = new win.DragEvent('drop', {
        dataTransfer: data, clientX: point.x, clientY: point.y, bubbles: true, cancelable: true, composed: true
      });
      ownEvents.add(copy);
      target.dispatchEvent(copy);
      return copy.defaultPrevented;
    }

    function fireFileEvents(input) {
      ['input', 'change'].forEach(function (type) {
        var copy = new win.Event(type, { bubbles: true });
        ownEvents.add(copy);
        input.dispatchEvent(copy);
      });
    }

    /** Dropped text is masked like a paste; dropped files go to dropFiles. */
    function onDrop(event) {
      // a drop on a file input becomes its change event, handled by onFileInput
      if (!masksDrops() || ownEvents.has(event) || !event.dataTransfer || isFileInput(event.target)) return null;
      var files = Array.prototype.slice.call(event.dataTransfer.files || []);
      if (files.length) return dropFiles(event, files);
      var target = editableFrom(event.target);
      var text = event.dataTransfer.getData('text/plain');
      if (!target || !text) return null;
      var result = vault.sanitize(text, Settings.toSanitizerOptions(settings));
      if (!result.changed) return null;
      event.preventDefault();
      event.stopImmediatePropagation();
      var data = new pageWin.DataTransfer();
      data.setData('text/plain', result.sanitizedText);
      if (!redispatchDrop(event.target, data, { x: event.clientX, y: event.clientY })) typeInto(target, result.sanitizedText);
      lastPaste = { target: target, placeholders: result.placeholdersUsed.slice() };
      showMasked(Settings.describeMasking(result, {}), target, pasteOriginal, Settings.t('dropOriginal'));
      return null;
    }

    function dropFiles(event, files) {
      if (!files.some(screened)) return null;
      // the files are read before the page sees the drop, so it gets our drop instead
      event.preventDefault();
      event.stopImmediatePropagation();
      var target = event.target;
      var point = { x: event.clientX, y: event.clientY };
      return holdTooLarge(files, target, function (out) {
        redispatchDrop(target, transferOf(out), point);
      }).then(function (held) {
        return held ? 'held' : maskFiles(files);
      }).then(function (masked) {
        if (masked === 'held') return false;
        if (!masked) return redispatchDrop(target, transferOf(files), point);
        redispatchDrop(target, masked.data, point);
        showMasked(Settings.describeFiles(masked.total, masked.names), target, function () {
          hideNotice();
          redispatchDrop(target, transferOf(files), point);
        }, Settings.t('attachOriginal'));
        return true;
      });
    }

    /** A pasted file (#85): text files are read before the page sees the paste, so it gets our paste instead. */
    function pasteFiles(event, files) {
      event.preventDefault();
      event.stopImmediatePropagation();
      var target = event.target;
      var text = event.clipboardData.getData('text/plain');
      return holdTooLarge(files, target, function (out) {
        if (!redispatchPaste(target, out, text)) blockedPaste(target, files);
      }).then(function (held) {
        return held ? 'held' : maskFiles(files);
      }).then(function (masked) {
        if (masked === 'held') return false;
        if (!masked) return redispatchPaste(target, files, text) || blockedPaste(target, files);
        if (!redispatchPaste(target, masked.files, text)) return blockedPaste(target, files);
        showMasked(Settings.describeFiles(masked.total, masked.names), target, function () {
          hideNotice();
          redispatchPaste(target, files, text);
        }, Settings.t('attachOriginal'));
        return true;
      }).then(null, function () { return blockedPaste(target, files); });
    }

    /** Hands the page our own paste with `files`; false when this browser's paste events cannot carry files. */
    function redispatchPaste(target, files, text) {
      var data = transferOf(files);
      var init = { clipboardData: data, bubbles: true, cancelable: true, composed: true };
      if (text) {
        data.setData('text/plain', text);
        init.dataType = 'text/plain';
        init.data = text;
      }
      // Gecko's constructor ignores clipboardData and fills the event's transfer from dataType / data; the files go
      // in through the page's view of that transfer (wrappedJSObject), or the page would not see them (as pageWin)
      var copy = new win.ClipboardEvent('paste', init);
      var own = copy.clipboardData;
      if (own && own !== data && !own.files.length) {
        var pageOwn = own.wrappedJSObject || own;
        try {
          files.forEach(function (file) { pageOwn.items.add(file); });
        } catch (_e) { /* a read-only transfer: checked below */ }
      }
      if (!own || own.files.length !== files.length) return false;
      ownEvents.add(copy);
      // in Firefox the listener may get another wrapper of `copy`: a flag spans the synchronous dispatch
      redispatching = true;
      try {
        target.dispatchEvent(copy);
      } finally {
        redispatching = false;
      }
      return true;
    }

    /** The paste is stopped, never sent as it is: this browser cannot hand the page a checked copy (#85). */
    function blockedPaste(target, files) {
      showNotice(Settings.describeBlockedPaste(files.filter(screened).map(fileName)), target, null);
      return false;
    }

    /** A file input's input/change: text files that hold secrets are swapped for masked copies before the page reads them. */
    function onFileInput(event) {
      var input = event.target;
      if (!isFileInput(input) || ownEvents.has(event) || !masksDrops()) return null;
      var files = Array.prototype.slice.call(input.files || []);
      if (!files.some(screened)) return null;
      // the page hears input and change again once the files are masked
      event.stopImmediatePropagation();
      if (event.type === 'input') return null;
      // nor may the page find an unchecked large file in the input before the user's say
      var emptied = files.some(tooLarge);
      if (emptied) setInputFiles(input, []);
      return holdTooLarge(files, input, function (out) {
        setInputFiles(input, out);
        fireFileEvents(input);
      }).then(function (held) {
        return held ? 'held' : maskFiles(files);
      }).then(function (masked) {
        if (masked === 'held') return false;
        if (masked || emptied) setInputFiles(input, masked ? masked.files : files);
        fireFileEvents(input);
        if (!masked) return false;
        showMasked(Settings.describeFiles(masked.total, masked.names), input, function () {
          hideNotice();
          setInputFiles(input, files);
          fireFileEvents(input);
        }, Settings.t('attachOriginal'));
        return true;
      });
    }

    function hasProRules() {
      return settings.customPatterns.length + settings.companyDomains.length > 0 || settings.namesToMask.length > core.FREE_NAMES_TO_MASK;
    }

    function waitAtMost(promise, ms) {
      return Promise.race([promise, new Promise(function (resolve) { timers.setTimeout(resolve, ms); })]);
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
      if (replaced) kept = kept.concat(paste.placeholders);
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

    /** The element whose text is matched as one string: a code block, else the nearest block element. */
    function blockOf(node) {
      var el = node.nodeType === 1 ? node : node.parentElement;
      if (!el || el.closest(OWN_SELECTOR)) return null;
      return el.closest('pre') || el.closest(BLOCK_SELECTOR) || el;
    }

    function textsIn(block) {
      var texts = [];
      var walker = doc.createTreeWalker(block, 4);
      for (var t = walker.nextNode(); t; t = walker.nextNode()) {
        if (!t.parentElement.closest(SKIP_SELECTOR)) texts.push(t);
      }
      return texts;
    }

    /**
     * Shows the real value of each known placeholder in the block around `node`; returns how many it shows.
     * Only Ranges point into the page: its nodes are never split, wrapped or replaced.
     */
    function reveal(node) {
      if (!settings.revealReplies || vault.size() === 0) return 0;
      var block = blockOf(node);
      if (!block || !block.isConnected) return 0;
      forget(function (entry) { return block.contains(entry.range.startContainer); });
      var texts = textsIn(block);
      var starts = [];
      var joined = '';
      for (var i = 0; i < texts.length; i++) {
        starts.push(joined.length);
        joined += texts[i].nodeValue;
      }
      var count = 0;
      var at = 0;
      joined.replace(PLACEHOLDER_RE, function (token, offset) {
        if (!knownToken(token)) return token;
        var range = doc.createRange();
        while (starts[at] + texts[at].nodeValue.length <= offset) at += 1;
        range.setStart(texts[at], offset - starts[at]);
        var end = at;
        while (starts[end] + texts[end].nodeValue.length < offset + token.length) end += 1;
        range.setEnd(texts[end], offset + token.length - starts[end]);
        shown.push({ range: range, token: token, block: block, box: valueBox(token, texts[at].parentElement) });
        count += 1;
        return token;
      });
      if (count) scheduleLayout();
      return count;
    }

    function overlayLayer() {
      if (!overlay) {
        var host = doc.createElement(OVERLAY_TAG);
        var shadow = host.attachShadow({ mode: 'closed' });
        var style = doc.createElement('style');
        style.textContent =
          ':host{all:initial;position:fixed;top:0;left:0;width:0;height:0;overflow:visible;z-index:2147483646;' +
          'pointer-events:none}.v{position:absolute;box-sizing:border-box;margin:0;padding:0 2px;border-radius:3px;' +
          'white-space:pre;overflow:hidden;text-overflow:ellipsis;pointer-events:auto;' +
          'box-shadow:inset 0 -1px 0 rgba(16,185,129,.7)}.v[hidden]{display:none}';
        shadow.appendChild(style);
        overlay = { host: host, shadow: shadow };
      }
      if (!overlay.host.isConnected) doc.documentElement.appendChild(overlay.host);
      return overlay.shadow;
    }

    /** The page's background behind `el`, so the value hides the placeholder it is drawn over. */
    function backgroundOf(el) {
      for (; el; el = el.parentElement) {
        var bg = win.getComputedStyle(el).backgroundColor;
        if (bg && bg !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(bg)) return bg;
      }
      return 'Canvas';
    }

    function valueBox(token, el) {
      var css = win.getComputedStyle(el);
      var box = doc.createElement('span');
      box.className = 'v';
      box.hidden = true;
      box.textContent = vault.restore(token).restoredText;
      box.title = Settings.t('shownHere', token);
      box.style.fontFamily = css.fontFamily;
      box.style.fontSize = css.fontSize;
      box.style.fontWeight = css.fontWeight;
      box.style.fontStyle = css.fontStyle;
      box.style.color = css.color;
      box.style.backgroundColor = backgroundOf(el);
      box.style.backgroundImage = 'linear-gradient(rgba(16,185,129,.18),rgba(16,185,129,.18))';
      overlayLayer().appendChild(box);
      return box;
    }

    function forget(test) {
      shown = shown.filter(function (entry) {
        if (!test(entry)) return true;
        entry.box.remove();
        return false;
      });
    }

    function scheduleLayout() {
      if (layoutFrame !== null || !shown.length) return;
      layoutFrame = win.requestAnimationFrame(layout);
    }

    /** Places each value over its placeholder; hides it where the placeholder is scrolled away or covered. */
    function layout() {
      layoutFrame = null;
      forget(function (entry) {
        return !entry.range.startContainer.isConnected || entry.range.toString() !== entry.token;
      });
      for (var i = 0; i < shown.length; i++) place(shown[i]);
      return shown.length;
    }

    function place(entry) {
      var rect = entry.range.getClientRects()[0];
      var box = entry.box;
      if (!rect || !rect.width || !rect.height || !onTop(entry, rect)) {
        box.hidden = true;
        return;
      }
      var right = entry.block.getBoundingClientRect().right;
      box.hidden = false;
      box.style.left = rect.left + 'px';
      box.style.top = rect.top + 'px';
      box.style.height = rect.height + 'px';
      box.style.lineHeight = rect.height + 'px';
      box.style.minWidth = rect.width + 'px';
      box.style.maxWidth = Math.max(rect.width, right - rect.left) + 'px';
    }

    /** True when the page shows the placeholder at its centre: not clipped by a scroller, not under a dialog. */
    function onTop(entry, rect) {
      var hits = doc.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      var owner = entry.range.commonAncestorContainer;
      if (owner.nodeType !== 1) owner = owner.parentElement;
      for (var i = 0; i < hits.length; i++) {
        if (hits[i] === overlay.host) continue;
        return owner.contains(hits[i]);
      }
      return false;
    }

    function onMutations(records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === 'characterData') pending.push(r.target);
        for (var j = 0; j < r.addedNodes.length; j++) pending.push(r.addedNodes[j]);
      }
      scheduleLayout();
      // wait until a streamed reply pauses before matching it again
      timers.clearTimeout(flushTimer);
      flushTimer = timers.setTimeout(flush, 300);
    }

    function flush() {
      var nodes = pending;
      pending = [];
      var blocks = [];
      for (var i = 0; i < nodes.length; i++) {
        var block = nodes[i].isConnected ? blockOf(nodes[i]) : null;
        if (block && blocks.indexOf(block) < 0) blocks.push(block);
      }
      var count = 0;
      for (var k = 0; k < blocks.length; k++) {
        // a block inside another changed block is matched with it
        var inner = blocks.some(function (other) { return other !== blocks[k] && other.contains(blocks[k]); });
        if (!inner) count += reveal(blocks[k]);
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
      if (!settings.revealReplies) forget(function () { return true; });
      if (!settings.licenseKey) {
        verifiedKey = '';
        licenceUnchecked = false;
        vault.deactivateLicense();
        return Promise.resolve(false);
      }
      if (settings.licenseKey === verifiedKey) return Promise.resolve(vault.isPro());
      return checkLicence(settings.licenseKey);
    }

    /** A check that never reached Gumroad decides nothing: it is tried again on the next chance (#68). */
    function checkLicence(key) {
      root.fetch = relayFetch;
      return vault.verifyGumroadLicense(key).then(function (res) {
        licenceUnchecked = res.reason === 'network_error';
        if (!licenceUnchecked) verifiedKey = key;
        return vault.isPro();
      });
    }

    function loadSettings() {
      return Promise.all([ext.storage.local.get(null), Settings.readManaged(ext)]).then(function (r) {
        return applySettings(Settings.merge(r[0], r[1]));
      });
    }

    function onOnline() {
      if (licenceUnchecked) loadSettings();
    }

    win.addEventListener('paste', onPaste, true);
    win.addEventListener('copy', onCopy, true);
    win.addEventListener('cut', onCopy, true);
    win.addEventListener(COPY_EVENT, onPageCopy);
    win.addEventListener('drop', onDrop, true);
    win.addEventListener('input', onFileInput, true);
    win.addEventListener('change', onFileInput, true);
    win.addEventListener('online', onOnline);
    win.addEventListener('keydown', onKeyDown, true);
    win.addEventListener('focusin', onFocusIn, true);
    // a composer the page focused before this script ran sends no focusin (#102)
    lastComposer = composerFrom(doc.activeElement);
    win.addEventListener('resize', function () { if (!notice.panel.hidden) placeNotice(); });
    win.addEventListener('click', onSendClick, true);
    win.addEventListener('submit', onSubmit, true);
    win.addEventListener('scroll', scheduleLayout, true);
    win.addEventListener('resize', scheduleLayout);
    var observer = new win.MutationObserver(onMutations);
    observer.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });
    ext.storage.onChanged.addListener(function (changes, area) {
      // the rating counter is no setting: its writes reload nothing
      if (area === 'managed' || area === 'local' && Object.keys(changes).some(function (k) { return RATING_KEYS.indexOf(k) === -1; })) loadSettings();
    });
    // the toolbar popup's status line (#120): a count only, never a value or a placeholder. `covered` leaves the main
    // switch out: the popup knows it first, while this tab may not have reloaded its settings yet (#128)
    function onStatus(message, _sender, sendResponse) {
      if (!message || message.type !== STATUS_MESSAGE) return false;
      sendResponse({ masked: vault.size(), covered: !siteOff() });
      return false;
    }
    ext.runtime.onMessage.addListener(onStatus);
    var ready = loadSettings();

    return {
      ready: ready,
      vault: vault,
      notice: notice,
      settings: function () { return settings; },
      reveal: reveal,
      flush: flush,
      layout: layout,
      /** What the overlay shows (its shadow root is closed): one entry per revealed placeholder. */
      revealed: function () {
        return shown.map(function (e) { return { token: e.token, value: e.box.textContent, hidden: e.box.hidden, style: e.box.style }; });
      },
      held: function () { return held; },
      licenceUnchecked: function () { return licenceUnchecked; },
      pasteOriginal: pasteOriginal,
      onPageCopy: onPageCopy,
      onPaste: onPaste,
      onDrop: onDrop,
      onFileInput: onFileInput,
      typeInto: typeInto,
      applySettings: applySettings,
      relayFetch: relayFetch,
      onStatus: onStatus,
      stop: function () {
        win.removeEventListener('paste', onPaste, true);
        win.removeEventListener('copy', onCopy, true);
        win.removeEventListener('cut', onCopy, true);
        win.removeEventListener(COPY_EVENT, onPageCopy);
        win.removeEventListener('drop', onDrop, true);
        win.removeEventListener('input', onFileInput, true);
        win.removeEventListener('change', onFileInput, true);
        win.removeEventListener('online', onOnline);
        win.removeEventListener('keydown', onKeyDown, true);
        win.removeEventListener('focusin', onFocusIn, true);
        win.removeEventListener('click', onSendClick, true);
        win.removeEventListener('submit', onSubmit, true);
        win.removeEventListener('scroll', scheduleLayout, true);
        win.removeEventListener('resize', scheduleLayout);
        observer.disconnect();
        ext.runtime.onMessage.removeListener(onStatus);
        timers.clearTimeout(flushTimer);
        timers.clearTimeout(hideTimer);
        if (layoutFrame !== null) win.cancelAnimationFrame(layoutFrame);
      }
    };
  }

  var running = root.PasteShieldContent;
  var api = { start: start, editableFrom: editableFrom, GUMROAD_MESSAGE: GUMROAD_MESSAGE, STATUS_MESSAGE: STATUS_MESSAGE };
  root.PasteShieldContent = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  /* node:coverage ignore next 13 */ // runs only as a real content script; the e2e loads it in Chromium
  } else if (running && running.instance) {
    // injected into a tab that already runs it (install-time injection racing the manifest's, #119): one set of handlers
    root.PasteShieldContent = running;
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
