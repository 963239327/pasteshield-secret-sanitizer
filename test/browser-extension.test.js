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

test('content: replies show known placeholders locally and leave the page text alone', async function () {
  var t = await startContent('<div id="chat"></div><textarea id="box"></textarea>');
  var chat = t.doc.getElementById('chat');
  assert.equal(t.cs.reveal(chat), 0, 'empty vault');
  paste(t.win, t.doc.getElementById('box'), ENV_TEXT);

  var reply = t.doc.createElement('p');
  reply.textContent = 'Use <OPENAI_KEY_1> but not <UNKNOWN_KEY_2>.';
  chat.appendChild(reply);
  var edge = t.doc.createElement('p');
  edge.textContent = '<OPENAI_KEY_1>';
  chat.appendChild(edge);
  var none = t.doc.createElement('p');
  none.textContent = 'only <UNKNOWN_KEY_2> here';
  chat.appendChild(none);
  var plain = t.doc.createElement('p');
  plain.textContent = 'no tokens';
  chat.appendChild(plain);
  await wait(400);
  var values = chat.querySelectorAll('pasteshield-value');
  assert.equal(values.length, 2, 'the observer revealed both known placeholders after the reply paused');
  assert.equal(reply.textContent, 'Use <OPENAI_KEY_1> but not <UNKNOWN_KEY_2>.', 'the page keeps the placeholder');
  assert.equal(chat.innerHTML.indexOf(F.OPENAI_KEY), -1);
  assert.equal(values[0].shadowRoot, null, 'the real value sits in a closed shadow root');

  // streamed text: a character update is checked again
  var stream = t.doc.createElement('p');
  stream.textContent = 'x';
  chat.appendChild(stream);
  await wait(0);
  stream.firstChild.nodeValue = 'now <OPENAI_KEY_1>';
  await wait(0);
  assert.equal(t.cs.flush(), 1);
  var gone = t.doc.createElement('p');
  gone.textContent = '<OPENAI_KEY_1>';
  chat.appendChild(gone);
  await wait(0);
  gone.remove();
  assert.equal(t.cs.flush(), 0, 'removed nodes are skipped');

  assert.equal(t.cs.reveal(t.doc.createTextNode('<OPENAI_KEY_1>')), 0, 'a detached text node');
  var box = t.doc.getElementById('box');
  assert.equal(t.cs.reveal(box), 0, 'inputs are never rewritten');
  var direct = t.doc.createElement('p');
  direct.textContent = '<OPENAI_KEY_1>';
  chat.appendChild(direct);
  assert.equal(t.cs.reveal(direct.firstChild), 1);
  await t.cs.applySettings({ revealReplies: false });
  var off = t.doc.createElement('p');
  off.textContent = '<OPENAI_KEY_1>';
  chat.appendChild(off);
  assert.equal(t.cs.reveal(off), 0, 'switched off');
  await done(t);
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
