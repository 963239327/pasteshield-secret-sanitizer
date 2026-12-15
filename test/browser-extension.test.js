'use strict';

// PasteShield browser extension (#65): settings, content script, background worker and options page, in happy-dom.
// The real extension runs in Chromium in scripts/e2e-browser.mjs.

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var Window = require('happy-dom').Window;

var h = require('./helpers/harness');
var F = require('./helpers/fixtures');
var gumroad = require('./helpers/fake-gumroad');
var core = require('../sanitizer-core.js');
var Settings = require('../browser-extension/src/settings.js');
var Content = require('../browser-extension/src/content.js');
var Background = require('../browser-extension/src/background.js');
var Options = require('../browser-extension/src/options.js');

var KEYS = gumroad.KEYS;
var ENV_TEXT = 'OPENAI_API_KEY=' + F.OPENAI_KEY + '\nDEBUG=true';
var OPTIONS_HTML = fs.readFileSync(path.join(__dirname, '..', 'browser-extension', 'src', 'options.html'), 'utf8')
  .replace(/<script[^>]*><\/script>/g, '');
var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

/** A WebExtension namespace with in-memory storage. `opts.firefox` adds browser_specific_settings. */
function fakeExt(initial, opts) {
  opts = opts || {};
  var store = Object.assign({}, initial);
  var changed = [];
  var ext = {
    store: store,
    opened: 0,
    listeners: { message: [], installed: [], clicked: [] },
    storage: {
      local: {
        get: function () { return Promise.resolve(Object.assign({}, store)); },
        set: function (v) {
          Object.assign(store, v);
          changed.forEach(function (l) { l(v, 'local'); });
          return Promise.resolve();
        }
      },
      onChanged: { addListener: function (l) { changed.push(l); } }
    },
    runtime: {
      getManifest: function () { return opts.firefox ? { browser_specific_settings: { gecko: {} } } : {}; },
      openOptionsPage: function () { ext.opened += 1; },
      onMessage: { addListener: function (l) { ext.listeners.message.push(l); } },
      onInstalled: { addListener: function (l) { ext.listeners.installed.push(l); } },
      sendMessage: opts.sendMessage || function (message) {
        // the content script talks to the real background code, which uses the fake Gumroad API
        return new Promise(function (resolve) {
          Background.handleMessage(ext, opts.fetch || gumroad.createFakeGumroad().fetch, message, resolve);
        });
      }
    },
    action: { onClicked: { addListener: function (l) { ext.listeners.clicked.push(l); } } },
    permissions: {
      contains: function () { return Promise.resolve(opts.consent !== false); },
      request: function () { return Promise.resolve(opts.consent !== false); }
    },
    fireStorage: function (area) { changed.forEach(function (l) { l({}, area); }); }
  };
  return ext;
}

function page(html) {
  var win = new Window({ url: 'https://chatgpt.com/' });
  win.document.body.innerHTML = html || '';
  win.document.execCommand = function () { return false; };
  return win;
}

async function startContent(html, stored, opts) {
  var win = page(html);
  var ext = fakeExt(stored, opts);
  var cs = Content.start({ core: core, settings: Settings, document: win.document, window: win, ext: ext });
  await cs.ready;
  return { win: win, doc: win.document, ext: ext, cs: cs };
}

async function done(t) {
  t.cs.stop();
  await t.win.happyDOM.close();
}

function paste(win, target, text) {
  var data = new win.DataTransfer();
  if (text !== undefined) data.setData('text/plain', text);
  var e = new win.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}

test('settings: normalize fills defaults, keeps typed values and drops junk', function () {
  assert.deepEqual(Settings.normalize(null), Settings.DEFAULTS);
  var s = Settings.normalize({ enabled: false, revealReplies: 'yes', licenseKey: '  K  ', companyDomains: [' a.example ', '', null], customPatterns: 'x', other: 1 });
  assert.equal(s.enabled, false);
  assert.equal(s.revealReplies, true);
  assert.equal(s.licenseKey, 'K');
  assert.deepEqual(s.companyDomains, ['a.example']);
  assert.deepEqual(s.customPatterns, []);
  assert.equal('other' in s, false);
  assert.equal(Settings.normalize({ licenseKey: 5 }).licenseKey, '');
  assert.deepEqual(Settings.toSanitizerOptions({ redactEmails: false }), {
    redactEmails: false, redactInternalIps: true, entropyDetection: true, customPatterns: [], companyDomains: []
  });
  assert.deepEqual(Settings.parseLines(' a \r\n\nb\n'), ['a', 'b']);
  assert.deepEqual(Settings.parseLines(undefined), []);
});

test('settings: the notice counts secrets and mentions gated custom rules', function () {
  assert.match(Settings.describeMasking({ totalRedactions: 1, countsByCategory: { OPENAI_KEY: 1 }, proGatedCustomRules: 0 }),
    /^PasteShield masked 1 secret \(OPENAI_KEY\)\. The AI sees placeholders/);
  var two = Settings.describeMasking({ totalRedactions: 2, proGatedCustomRules: 1 });
  assert.match(two, /masked 2 secrets \(\)\. Your custom rules apply with Pro\./);
  assert.match(Settings.describeMasking({ totalRedactions: 0, proGatedCustomRules: 1 }, { licenceUnchecked: true }),
    /^PasteShield pasted this as is\. Your custom rules are off: PasteShield could not check your licence/);
});

test('content: a paste with secrets reaches a textarea masked, with a notice', async function () {
  var t = await startContent('<textarea id="box"></textarea>');
  var box = t.doc.getElementById('box');
  box.value = 'ab';
  box.setSelectionRange(1, 1);
  var inputs = 0;
  box.addEventListener('input', function () { inputs += 1; });
  var e = paste(t.win, box, ENV_TEXT);
  assert.equal(e.defaultPrevented, true);
  assert.equal(box.value.indexOf(F.OPENAI_KEY), -1);
  assert.match(box.value, /^aOPENAI_API_KEY=<OPENAI_KEY_1>\nDEBUG=trueb$/);
  assert.equal(inputs, 1);
  assert.equal(t.cs.notice.panel.hidden, false);
  assert.ok(t.cs.notice.host.isConnected);
  await wait(70);
  assert.match(t.cs.notice.status.textContent, /masked 1 secret \(OPENAI_KEY\)/);
  // a second paste reuses the notice that is already on the page
  paste(t.win, box, F.OPENAI_KEY);
  assert.equal(t.doc.querySelectorAll('pasteshield-notice').length, 1);
  t.cs.notice.dismiss.click();
  assert.equal(t.cs.notice.panel.hidden, true);
  await done(t);
});

test('content: an editor that handles paste itself gets the masked text through its own handler', async function () {
  var t = await startContent('<div id="ed" contenteditable="true"><p id="p">x</p></div>');
  var ed = t.doc.getElementById('ed');
  var seen = [];
  ed.addEventListener('paste', function (e) {
    seen.push(e.clipboardData.getData('text/plain'));
    e.preventDefault();
  });
  paste(t.win, t.doc.getElementById('p'), ENV_TEXT);
  assert.equal(seen.length, 1, 'the page sees only the masked paste');
  assert.match(seen[0], /<OPENAI_KEY_1>/);
  assert.equal(seen[0].indexOf(F.OPENAI_KEY), -1);
  await done(t);
});

test('content: typing into a contenteditable keeps or creates the caret', async function () {
  var t = await startContent('<div id="ed" contenteditable="true">hello</div><p id="out">out</p>');
  var ed = t.doc.getElementById('ed');
  var sel = t.win.getSelection();
  sel.removeAllRanges();
  assert.equal(t.cs.typeInto(ed, ' A'), 'value');
  assert.equal(ed.textContent, 'hello A');
  var r = t.doc.createRange();
  r.setStart(ed.firstChild, 0);
  r.setEnd(ed.firstChild, 0);
  sel.removeAllRanges();
  sel.addRange(r);
  t.cs.typeInto(ed, '>');
  assert.equal(ed.textContent, '>hello A');
  var outside = t.doc.createRange();
  outside.selectNodeContents(t.doc.getElementById('out'));
  sel.removeAllRanges();
  sel.addRange(outside);
  t.cs.typeInto(ed, '!');
  assert.equal(ed.textContent, '>hello A!');
  assert.equal(t.doc.getElementById('out').textContent, 'out');
  t.doc.execCommand = function () { return true; };
  assert.equal(t.cs.typeInto(ed, 'z'), 'command');
  await done(t);
});

test('content: pastes it should not touch pass through', async function () {
  var t = await startContent('<textarea id="box"></textarea><input id="check" type="checkbox"><input id="name"><p id="text">x</p>');
  var box = t.doc.getElementById('box');
  assert.equal(paste(t.win, box, 'just a sentence').defaultPrevented, false, 'nothing to mask');
  assert.equal(paste(t.win, box, '').defaultPrevented, false, 'no text');
  assert.equal(paste(t.win, t.doc.getElementById('text'), ENV_TEXT).defaultPrevented, false, 'not an input');
  assert.equal(paste(t.win, t.doc.getElementById('check'), ENV_TEXT).defaultPrevented, false, 'not a text field');
  assert.equal(paste(t.win, t.doc.getElementById('name'), ENV_TEXT).defaultPrevented, true, 'a text input is masked');
  var bare = new t.win.Event('paste', { bubbles: true, cancelable: true });
  box.dispatchEvent(bare);
  assert.equal(bare.defaultPrevented, false, 'no clipboard data');
  await t.ext.storage.local.set({ enabled: false });
  await wait(0);
  assert.equal(t.cs.settings().enabled, false);
  assert.equal(paste(t.win, box, ENV_TEXT).defaultPrevented, false, 'switched off');
  t.ext.fireStorage('sync');
  await done(t);
});

test('content: "Paste original" puts the real values back', async function () {
  var t = await startContent('<textarea id="box"></textarea><div id="ed" contenteditable="true"><p>start</p></div>');
  assert.equal(t.cs.pasteOriginal(), 0, 'nothing pasted yet');
  var box = t.doc.getElementById('box');
  paste(t.win, box, ENV_TEXT + '\nAGAIN=' + F.OPENAI_KEY);
  t.cs.notice.original.click();
  assert.equal(box.value, ENV_TEXT + '\nAGAIN=' + F.OPENAI_KEY);
  assert.equal(t.cs.notice.panel.hidden, true);
  assert.equal(t.cs.pasteOriginal(), 0, 'only once');

  var ed = t.doc.getElementById('ed');
  paste(t.win, ed.firstChild, F.AWS_ACCESS_KEY);
  assert.match(ed.textContent, /<AWS_ACCESS_KEY_1>/);
  assert.equal(t.cs.pasteOriginal(), 1);
  assert.equal(ed.textContent.indexOf('<AWS_ACCESS_KEY_1>'), -1);
  assert.ok(ed.textContent.includes(F.AWS_ACCESS_KEY));

  paste(t.win, box, F.OPENAI_KEY);
  box.remove();
  assert.equal(t.cs.pasteOriginal(), 0, 'the input is gone');
  await done(t);
});

/** Stubs layout in happy-dom: `data-rect` on a placeholder's element = none | flat | thin; `geo.cover` / `geo.away`. */
function stubGeometry(t) {
  var geo = { cover: null, away: false, last: null };
  t.win.Range.prototype.getClientRects = function () {
    geo.last = this;
    var kind = this.startContainer.parentElement.closest('[data-rect]');
    kind = kind && kind.getAttribute('data-rect');
    if (kind === 'none') return [];
    return [{ left: 10, top: 20, width: kind === 'thin' ? 0 : 50, height: kind === 'flat' ? 0 : 16 }];
  };
  t.doc.elementsFromPoint = function () {
    var host = t.doc.querySelector('pasteshield-overlay');
    if (geo.away) return [host];
    return [host, geo.cover || geo.last.startContainer.parentElement];
  };
  return geo;
}

test('content: replies show known placeholders in an overlay and never change the page (#66, #69)', async function () {
  var t = await startContent('<div id="chat" style="background-color: rgb(1, 2, 3)"></div>' +
    '<div style="background-color: rgba(0, 0, 0, 0)"><p id="clear" style="background-color: transparent">x</p></div>' +
    '<textarea id="box"></textarea>');
  var proto = t.win.Range.prototype;
  var rects = proto.getClientRects;
  var geo = stubGeometry(t);
  var chat = t.doc.getElementById('chat');
  assert.equal(t.cs.reveal(chat), 0, 'empty vault');
  paste(t.win, t.doc.getElementById('box'), ENV_TEXT);

  chat.innerHTML = '<p id="reply">Use <OPENAI_KEY_1> but not <UNKNOWN_KEY_2>.</p>'.replace(/<([A-Z])/g, '&lt;$1').replace(/_(\d)>/g, '_$1&gt;') +
    // Prism splits the placeholder across spans (#66)
    '<pre id="code"><code>export KEY=<span class="token operator">&lt;</span>OPENAI_KEY_<span class="n">1&gt;</span>\n</code></pre>' +
    '<p>no tokens</p>';
  var before = chat.innerHTML;
  await wait(400);
  var shown = t.cs.revealed();
  assert.equal(shown.length, 2, 'the observer found both known placeholders after the reply paused');
  assert.deepEqual(shown.map(function (s) { return s.value; }), [F.OPENAI_KEY, F.OPENAI_KEY]);
  assert.equal(chat.innerHTML, before, 'the page DOM is untouched');
  assert.equal(t.doc.documentElement.outerHTML.indexOf(F.OPENAI_KEY), -1, 'the value sits in a closed shadow root');
  assert.equal(t.doc.querySelector('pasteshield-overlay').shadowRoot, null);

  assert.equal(t.cs.layout(), 2);
  shown = t.cs.revealed();
  assert.equal(shown[0].hidden, false);
  assert.equal(shown[0].style.left, '10px');
  assert.equal(shown[0].style.minWidth, '50px');
  assert.equal(shown[0].style.backgroundColor, 'rgb(1, 2, 3)');
  geo.cover = t.doc.getElementById('box');
  t.cs.layout();
  assert.equal(t.cs.revealed()[0].hidden, true, 'hidden under another element');
  geo.cover = null;
  geo.away = true;
  t.cs.layout();
  assert.equal(t.cs.revealed()[0].hidden, true, 'hidden when scrolled away');
  geo.away = false;
  ['none', 'flat', 'thin'].forEach(function (kind) {
    t.doc.getElementById('reply').setAttribute('data-rect', kind);
    t.cs.layout();
    assert.equal(t.cs.revealed()[0].hidden, true, 'no box for rect ' + kind);
  });

  assert.equal(t.cs.reveal(t.doc.getElementById('code').querySelector('.n').firstChild), 1, 'matched again, not twice');
  assert.equal(t.cs.revealed().length, 2);

  // a framework rewrites or removes the nodes it owns: no error, the stale value goes away (#69)
  t.doc.getElementById('reply').textContent = 'Done.';
  t.doc.getElementById('code').remove();
  assert.equal(t.cs.layout(), 0);

  var clear = t.doc.getElementById('clear');
  clear.textContent = '<OPENAI_KEY_1>';
  await wait(0);
  clear.firstChild.nodeValue = 'streamed <OPENAI_KEY_1>';
  var nested = t.doc.createElement('div');
  nested.innerHTML = '<p>&lt;OPENAI_KEY_1&gt;</p>';
  chat.appendChild(nested);
  nested.firstChild.appendChild(t.doc.createTextNode(' more'));
  var gone = t.doc.createElement('p');
  gone.textContent = '<OPENAI_KEY_1>';
  chat.appendChild(gone);
  await wait(0);
  gone.remove();
  assert.equal(t.cs.flush(), 2, 'a nested block is matched once; removed nodes are skipped');
  assert.notEqual(t.cs.revealed()[0].style.backgroundColor, 'rgb(1, 2, 3)', 'no page background: the system Canvas colour');

  t.win.dispatchEvent(new t.win.Event('scroll'));
  await wait(50);
  assert.equal(t.cs.revealed()[1].hidden, false, 'a scroll places the values again');

  assert.equal(t.cs.reveal(t.doc.createTextNode('<OPENAI_KEY_1>')), 0, 'a detached text node');
  assert.equal(t.cs.reveal(t.cs.notice.host), 0, 'our own elements');
  assert.equal(t.cs.reveal(t.doc.getElementById('box')), 2, 'an input is skipped; its block is the page');
  assert.equal(t.cs.reveal(t.doc.documentElement), 2, 'an element outside every block is its own block');
  await t.cs.applySettings({ revealReplies: false });
  assert.equal(t.cs.revealed().length, 0, 'switched off: the overlay is cleared');
  assert.equal(t.cs.reveal(chat), 0, 'switched off');
  await t.cs.applySettings({});
  t.cs.reveal(chat);
  t.win.dispatchEvent(new t.win.Event('resize'));
  proto.getClientRects = rects;
  await done(t);
});

test('content: the notice stays while focused or hovered and gives focus back (#67)', async function () {
  var t = await startContent('<textarea id="box"></textarea>');
  var hides = new Map();
  var setT = t.win.setTimeout.bind(t.win);
  var clearT = t.win.clearTimeout.bind(t.win);
  t.win.setTimeout = function (fn, ms) {
    if (ms !== 15000) return setT(fn, ms);
    var id = {};
    hides.set(id, fn);
    return id;
  };
  t.win.clearTimeout = function (id) { if (!hides.delete(id)) clearT(id); };
  var box = t.doc.getElementById('box');
  paste(t.win, box, ENV_TEXT);
  var n = t.cs.notice;
  assert.equal(hides.size, 1, 'an untouched notice closes after 15 s');
  assert.equal(n.original.hidden, false);
  var ev = function (type, init) { return new t.win.Event(type, Object.assign({ bubbles: true, composed: true }, init)); };
  n.original.dispatchEvent(ev('focusin'));
  assert.equal(hides.size, 0, 'focus stops the timer');
  var out = ev('focusout');
  Object.defineProperty(out, 'relatedTarget', { value: n.dismiss });
  n.original.dispatchEvent(out);
  assert.equal(hides.size, 0, 'focus moving inside the notice keeps it');
  n.dismiss.dispatchEvent(ev('focusout'));
  assert.equal(hides.size, 1, 'focus leaving restarts it');
  n.panel.dispatchEvent(ev('pointerenter'));
  assert.equal(hides.size, 0, 'hover stops the timer');
  n.panel.dispatchEvent(ev('pointerleave'));
  assert.equal(hides.size, 1);
  n.original.dispatchEvent(ev('focusin'));
  n.panel.dispatchEvent(ev('keydown', { key: 'a' }));
  assert.equal(n.panel.hidden, false);
  n.panel.dispatchEvent(Object.assign(ev('keydown'), { key: 'Escape' }));
  assert.equal(n.panel.hidden, true, 'Escape closes it');
  assert.equal(t.doc.activeElement, box, 'focus goes back to the input');
  paste(t.win, box, ENV_TEXT);
  Array.from(hides.values())[0]();
  assert.equal(n.panel.hidden, true, 'the timer closes an untouched notice');
  await done(t);
});

test('content: a licence check that never reached Gumroad is tried again; Pro rules never go off silently (#68)', async function () {
  await h.withFetch(globalThis.fetch, async function () {
    var net = { up: false, hang: false };
    var opts = {
      sendMessage: function (message) {
        if (net.hang) return new Promise(function () {});
        if (!net.up) return Promise.resolve({ error: 'offline' });
        return new Promise(function (resolve) {
          Background.handleMessage(t.ext, gumroad.createFakeGumroad().fetch, message, resolve);
        });
      }
    };
    var stored = { licenseKey: KEYS.PRO, customPatterns: ['ACME_TICKET::ACME-[0-9]{6}'] };
    var t = await startContent('<textarea id="box"></textarea>', stored, opts);
    assert.equal(t.cs.vault.isPro(), false);
    assert.equal(t.cs.licenceUnchecked(), true);
    var box = t.doc.getElementById('box');
    var line = 'Customer ACME-482913 reports the outage';
    assert.equal(paste(t.win, box, line).defaultPrevented, true, 'held while the licence is checked again');
    await t.cs.held();
    assert.equal(box.value, line, 'still offline: the paste goes through');
    await wait(70);
    assert.match(t.cs.notice.status.textContent, /^PasteShield pasted this as is\. Your custom rules are off/);
    assert.equal(t.cs.notice.original.hidden, true, 'nothing to restore');

    box.value = '';
    paste(t.win, box, F.OPENAI_KEY + ' ' + line);
    await t.cs.held();
    await wait(70);
    assert.match(t.cs.notice.status.textContent, /masked 1 secret .*custom rules are off/);

    net.up = true;
    box.value = '';
    paste(t.win, box, line);
    await t.cs.held();
    assert.equal(box.value, 'Customer <ACME_TICKET_1> reports the outage', 'back online: the next paste is masked');
    assert.equal(t.cs.licenceUnchecked(), false);
    await done(t);

    net.up = false;
    var t2 = await startContent('', stored, opts);
    net.up = true;
    t2.win.dispatchEvent(new t2.win.Event('online'));
    await wait(20);
    assert.equal(t2.cs.vault.isPro(), true, 'coming online checks again');
    t2.win.dispatchEvent(new t2.win.Event('online'));
    await done(t2);

    net.up = false;
    var t3 = await startContent('<textarea id="box"></textarea>', { licenseKey: KEYS.PRO }, opts);
    assert.equal(paste(t3.win, t3.doc.getElementById('box'), line).defaultPrevented, false, 'no Pro rules: nothing to hold');
    net.hang = true;
    t3.cs.applySettings(stored);
    var e = paste(t3.win, t3.doc.getElementById('box'), line);
    assert.equal(e.defaultPrevented, true);
    assert.equal(await Promise.race([t3.cs.held().then(function () { return 'done'; }), wait(50).then(function () { return 'waiting'; })]),
      'waiting', 'a check that hangs is waited for at most a few seconds');
    await done(t3);
  });
});

test('content: a Pro key is checked through the worker and turns company domains on', async function () {
  await h.withFetch(globalThis.fetch, async function () {
    var t = await startContent('<textarea id="box"></textarea>', { licenseKey: KEYS.PRO, companyDomains: ['corp.example'] });
    assert.equal(t.cs.vault.isPro(), true);
    var box = t.doc.getElementById('box');
    paste(t.win, box, 'https://build.corp.example/x');
    assert.match(box.value, /<COMPANY_DOMAIN_1>/);
    assert.equal(await t.cs.applySettings({ licenseKey: KEYS.PRO }), true, 'the same key is not checked again');
    assert.equal(await t.cs.applySettings({}), false, 'removed');
    assert.equal(t.cs.vault.isPro(), false);
    await done(t);
  });
});

test('content: custom rules without Pro are named in the notice; a bad key stays free', async function () {
  await h.withFetch(globalThis.fetch, async function () {
    var t = await startContent('<textarea id="box"></textarea>', { licenseKey: KEYS.UNKNOWN, customPatterns: ['TICKET::TCK-\\d+'] });
    assert.equal(t.cs.vault.isPro(), false);
    paste(t.win, t.doc.getElementById('box'), F.OPENAI_KEY + ' TCK-123');
    await wait(70);
    assert.match(t.cs.notice.status.textContent, /Your custom rules apply with Pro/);
    await done(t);
  });
});

test('content: the licence relay reports a refusal or a missing reply as an error', async function () {
  var t = await startContent('', {}, { sendMessage: function () { return Promise.resolve(undefined); } });
  await assert.rejects(t.cs.relayFetch('u', { body: 'b' }), /no reply/);
  await done(t);
  var t2 = await startContent('', {}, { sendMessage: function () { return Promise.resolve({ error: 'refused' }); } });
  await assert.rejects(t2.cs.relayFetch('u', { body: 'b' }), /refused/);
  await done(t2);
  assert.equal(Content.editableFrom(null), null);
});

test('background: relays only the Gumroad check, with Firefox consent', async function () {
  var fake = gumroad.createFakeGumroad();
  var ext = fakeExt({});
  var replies = [];
  var push = function (r) { replies.push(r); };
  assert.equal(Background.handleMessage(ext, fake.fetch, null, push), false);
  assert.equal(Background.handleMessage(ext, fake.fetch, { type: 'other' }, push), false);
  assert.equal(Background.handleMessage(ext, fake.fetch, { type: Background.MESSAGE, url: 'https://evil.example/', body: 'x' }, push), false);
  assert.equal(Background.handleMessage(ext, fake.fetch, { type: Background.MESSAGE, url: Background.VERIFY_URL, body: {} }, push), false);
  assert.deepEqual(replies, [{ error: 'refused' }, { error: 'refused' }]);
  assert.equal(fake.calls.length, 0);

  var body = 'product_id=' + encodeURIComponent(gumroad.PRODUCT_IDS['pasteshield-pro']) + '&product_permalink=pasteshield-pro&license_key=' + KEYS.PRO;
  var reply = await new Promise(function (resolve) {
    assert.equal(Background.handleMessage(ext, fake.fetch, { type: Background.MESSAGE, url: Background.VERIFY_URL, body: body }, resolve), true);
  });
  assert.equal(reply.data.success, true);
  assert.equal(fake.calls[0].method, 'POST');

  var firefoxNo = fakeExt({}, { firefox: true, consent: false });
  reply = await new Promise(function (resolve) {
    Background.handleMessage(firefoxNo, fake.fetch, { type: Background.MESSAGE, url: Background.VERIFY_URL, body: body }, resolve);
  });
  assert.deepEqual(reply, { error: 'no consent' });
  assert.equal(fake.calls.length, 1);
  var firefoxYes = fakeExt({}, { firefox: true });
  reply = await new Promise(function (resolve) {
    Background.handleMessage(firefoxYes, function () { return Promise.reject(new Error('offline')); }, { type: Background.MESSAGE, url: Background.VERIFY_URL, body: body }, resolve);
  });
  assert.deepEqual(reply, { error: 'offline' });
  reply = await new Promise(function (resolve) {
    Background.handleMessage(ext, function () { return Promise.reject(null); }, { type: Background.MESSAGE, url: Background.VERIFY_URL, body: body }, resolve);
  });
  assert.deepEqual(reply, { error: 'null' });
});

test('background: first install and the toolbar button open the settings page', async function () {
  var ext = fakeExt({});
  Background.register(ext, gumroad.createFakeGumroad().fetch);
  ext.listeners.installed[0]({ reason: 'update' });
  assert.equal(ext.opened, 0);
  ext.listeners.installed[0]({ reason: 'install' });
  ext.listeners.clicked[0]();
  assert.equal(ext.opened, 2);
  var reply;
  assert.equal(ext.listeners.message[0]({ type: Background.MESSAGE }, {}, function (r) { reply = r; }), false);
  assert.deepEqual(reply, { error: 'refused' });
});

async function startOptions(stored, opts) {
  var win = new Window({ url: 'chrome-extension://pasteshield/options.html' });
  win.document.write(OPTIONS_HTML);
  var ext = fakeExt(stored, opts);
  var ui = Options.init({ document: win.document, ext: ext, core: core, settings: Settings });
  await ui.ready;
  var $ = function (id) { return win.document.getElementById(id); };
  return { win: win, ext: ext, ui: ui, $: $ };
}

test('options: shows stored settings and saves each change', async function () {
  var o = await startOptions({ enabled: false, companyDomains: ['a.example'], customPatterns: ['T::x'], licenseKey: 'K' });
  assert.equal(o.$('enabled').checked, false);
  assert.equal(o.$('companyDomains').value, 'a.example');
  assert.equal(o.$('customPatterns').value, 'T::x');
  assert.equal(o.$('licenseKey').value, 'K');
  assert.match(o.$('license-status').textContent, /A licence key is saved/);
  o.$('redactEmails').checked = false;
  o.$('redactEmails').dispatchEvent(new o.win.Event('change', { bubbles: true }));
  await wait(0);
  assert.equal(o.ext.store.redactEmails, false);
  assert.equal(o.$('saved').textContent, 'Saved.');
  o.$('licenseKey').value = 'typed';
  o.$('licenseKey').dispatchEvent(new o.win.Event('change', { bubbles: true }));
  assert.equal(o.ext.store.licenseKey, 'K', 'a typed key is saved only once it checks out');
  for (var label of o.win.document.querySelectorAll('input, textarea')) {
    assert.ok(label.closest('label') || o.win.document.querySelector('label[for="' + label.id + '"]'), label.id + ' has a label');
  }
  await o.win.happyDOM.close();
  var fresh = await startOptions({});
  assert.equal(fresh.$('license-status').textContent, '');
  await fresh.win.happyDOM.close();
});

test('options: activating and removing a licence key', async function () {
  var fake = gumroad.createFakeGumroad();
  await h.withFetch(fake.fetch, async function () {
    var o = await startOptions({});
    o.$('activate').click();
    await wait(0);
    assert.equal(o.$('license-error').textContent, Options.REASONS.empty);

    o.$('licenseKey').value = ' ' + KEYS.UNKNOWN + ' ';
    var r = await o.ui.activate();
    assert.equal(r.valid, false);
    assert.equal(o.$('license-error').textContent, Options.REASONS.invalid);
    assert.equal(o.ext.store.licenseKey, undefined);

    o.$('licenseKey').value = KEYS.REFUNDED;
    await o.ui.activate();
    assert.equal(o.$('license-error').textContent, Options.REASONS.refunded);

    o.$('licenseKey').value = KEYS.PRO;
    await o.ui.activate();
    assert.match(o.$('license-status').textContent, /PasteShield Pro is active/);
    assert.equal(o.$('license-error').textContent, '');
    assert.equal(o.ext.store.licenseKey, KEYS.PRO);

    o.$('licenseKey').value = KEYS.ALL_ACCESS;
    await o.ui.activate();
    assert.match(o.$('license-status').textContent, /CraftLeaf All-Access is active/);

    o.$('remove').click();
    await wait(0);
    assert.equal(o.ext.store.licenseKey, '');
    assert.equal(o.$('licenseKey').value, '');
    assert.equal(o.$('license-status').textContent, 'Licence key removed.');
    await o.win.happyDOM.close();
  });
});

test('options: an unreachable Gumroad keeps the key; Firefox asks for consent first', async function () {
  await h.withFetch(function () { return Promise.reject(new Error('offline')); }, async function () {
    var o = await startOptions({});
    o.$('licenseKey').value = KEYS.PRO;
    var r = await o.ui.activate();
    assert.equal(r.reason, 'network_error');
    assert.equal(o.$('licenseKey').value, KEYS.PRO);
    assert.equal(o.$('license-error').textContent, Options.REASONS.network_error);
    await o.win.happyDOM.close();
  });
  var fake = gumroad.createFakeGumroad();
  await h.withFetch(fake.fetch, async function () {
    var no = await startOptions({}, { firefox: true, consent: false });
    no.$('licenseKey').value = KEYS.PRO;
    assert.equal((await no.ui.activate()).reason, 'no_consent');
    assert.equal(no.$('license-error').textContent, Options.REASONS.no_consent);
    assert.equal(fake.calls.length, 0, 'nothing is sent without consent');
    await no.win.happyDOM.close();
    var yes = await startOptions({}, { firefox: true });
    yes.$('licenseKey').value = KEYS.PRO;
    assert.equal((await yes.ui.activate()).valid, true);
    await yes.win.happyDOM.close();
  });
  var odd = await startOptions({});
  odd.$('licenseKey').value = 'K';
  await h.withFetch(function () { return Promise.resolve({ json: function () { return Promise.resolve({ success: false }); } }); }, function () {
    return odd.ui.activate();
  });
  assert.equal(odd.$('license-error').textContent, Options.REASONS.invalid);
  await odd.win.happyDOM.close();
});
