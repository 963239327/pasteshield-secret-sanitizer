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
var Sites = require('../browser-extension/src/custom-sites.js');
var Popup = require('../browser-extension/src/popup.js');
var MANIFEST = require('../browser-extension/manifest.json');

var KEYS = gumroad.KEYS;
var ENV_TEXT = 'OPENAI_API_KEY=' + F.OPENAI_KEY + '\nDEBUG=true';
var OPTIONS_HTML = fs.readFileSync(path.join(__dirname, '..', 'browser-extension', 'src', 'options.html'), 'utf8')
  .replace(/<script[^>]*><\/script>/g, '');
var POPUP_HTML = fs.readFileSync(path.join(__dirname, '..', 'browser-extension', 'src', 'popup.html'), 'utf8')
  .replace(/<script[^>]*><\/script>/g, '');
var LOCALES = ['en', 'zh_CN', 'ja', 'de'];
var MESSAGES = Object.fromEntries(LOCALES.map(function (l) {
  return [l, JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'browser-extension', 'src', '_locales', l, 'messages.json'), 'utf8'))];
}));
var T = Settings.t;
Settings.useLanguage(fakeExt({}));
var SAMPLE_ENV = Options.sampleEnv(T);
var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
// Reading a 5 MB file takes longer than a fixed wait on a loaded machine
var noticeSays = async function (t, pattern) {
  var end = Date.now() + 10000;
  while (!(t.cs.notice && !t.cs.notice.panel.hidden && pattern.test(t.cs.notice.status.textContent)) && Date.now() < end) await wait(20);
};

/** A WebExtension namespace with in-memory storage. `opts.firefox` adds browser_specific_settings;
 * `opts.managed` is an administrator's policy (#109), `opts.managedFails` a browser that rejects reading it.
 * Open tabs (#119): `opts.tabs` are the chat tabs the query finds, `opts.refuse` tab ids that refuse injection,
 * `opts.tabsFail` / `opts.sessionFails` browsers whose tabs query or session storage rejects. */
function fakeExt(initial, opts) {
  opts = opts || {};
  var store = Object.assign({}, initial);
  var session = Object.assign({}, opts.session);
  var sessionCall = function (fn) { return opts.sessionFails ? Promise.reject(new Error('no session storage')) : Promise.resolve(fn()); };
  var changed = [];
  // host permissions the browser grants (#89); `opts.grantSites: false` makes the user decline
  var granted = new Set(opts.granted || []);
  var ext = {
    i18n: { getMessage: function (key) { return (MESSAGES[opts.locale || 'en'][key] || { message: '' }).message; } },
    store: store,
    session: session,
    opened: 0,
    queried: [],
    injected: [],
    granted: granted,
    requested: [],
    registered: [],
    sentTo: [],
    listeners: { message: [], installed: [], startup: [], removed: [], added: [] },
    storage: {
      local: {
        get: function () { return Promise.resolve(Object.assign({}, store)); },
        set: function (v) {
          Object.assign(store, v);
          changed.forEach(function (l) { l(v, 'local'); });
          return Promise.resolve();
        }
      },
      session: {
        get: function (k) { return sessionCall(function () { return k in session ? { [k]: session[k] } : {}; }); },
        set: function (v) { return sessionCall(function () { Object.assign(session, v); }); },
        remove: function (k) { return sessionCall(function () { delete session[k]; }); }
      },
      onChanged: { addListener: function (l) { changed.push(l); } }
    },
    tabs: {
      query: function (q) {
        ext.queried.push(q);
        return opts.tabsFail ? Promise.reject(new Error('tabs unavailable')) : Promise.resolve(opts.tabs || []);
      },
      // the popup's status question (#120): `opts.tabStatus` is the content script's answer, none means no script there
      sendMessage: function (tabId, message) {
        ext.sentTo.push([tabId, message]);
        return 'tabStatus' in opts ? Promise.resolve(opts.tabStatus) : Promise.reject(new Error('Receiving end does not exist'));
      }
    },
    runtime: {
      id: opts.id,
      getManifest: function () {
        var m = { content_scripts: MANIFEST.content_scripts };
        if (opts.firefox) m.browser_specific_settings = { gecko: {} };
        return m;
      },
      openOptionsPage: function () { ext.opened += 1; },
      onMessage: {
        addListener: function (l) { ext.listeners.message.push(l); },
        removeListener: function (l) { ext.listeners.message = ext.listeners.message.filter(function (x) { return x !== l; }); }
      },
      onInstalled: { addListener: function (l) { ext.listeners.installed.push(l); } },
      onStartup: { addListener: function (l) { ext.listeners.startup.push(l); } },
      sendMessage: opts.sendMessage || function (message) {
        // the content script talks to the real background code, which uses the fake Gumroad API
        return new Promise(function (resolve) {
          Background.handleMessage(ext, opts.fetch || gumroad.createFakeGumroad().fetch, message, resolve);
        });
      }
    },
    permissions: {
      contains: function (q) {
        if (q.origins) return Promise.resolve(q.origins.every(function (o) { return granted.has(o); }));
        return Promise.resolve(opts.consent !== false);
      },
      request: function (q) {
        if (!q.origins) return Promise.resolve(opts.consent !== false);
        ext.requested.push(q.origins);
        if (opts.grantSites === false) return Promise.resolve(false);
        q.origins.forEach(function (o) { granted.add(o); });
        return Promise.resolve(true);
      },
      remove: function (q) {
        q.origins.forEach(function (o) { granted.delete(o); });
        return Promise.resolve(true);
      },
      onRemoved: { addListener: function (l) { ext.listeners.removed.push(l); } },
      onAdded: { addListener: function (l) { ext.listeners.added.push(l); } }
    },
    scripting: {
      getRegisteredContentScripts: function (f) {
        if (opts.scriptingFails) return Promise.reject(new Error('scripting unavailable'));
        return Promise.resolve(ext.registered.filter(function (r) { return f.ids.indexOf(r.id) !== -1; }));
      },
      unregisterContentScripts: function (f) {
        ext.registered = ext.registered.filter(function (r) { return f.ids.indexOf(r.id) === -1; });
        return Promise.resolve();
      },
      registerContentScripts: function (list) {
        ext.registered = ext.registered.concat(list);
        return Promise.resolve();
      },
      executeScript: function (inj) {
        if ((opts.refuse || []).indexOf(inj.target.tabId) !== -1) return Promise.reject(new Error('Cannot access contents of the page'));
        ext.injected.push([inj.target.tabId, inj.world || 'ISOLATED', inj.files]);
        return Promise.resolve([{ result: null }]);
      }
    },
    fireStorage: function (area) { changed.forEach(function (l) { l({}, area); }); }
  };
  if (opts.managed || opts.managedFails) {
    ext.storage.managed = {
      get: function () {
        return opts.managedFails ? Promise.reject(new Error('no policy')) : Promise.resolve(Object.assign({}, opts.managed));
      }
    };
  }
  return ext;
}

function page(html, url) {
  var win = new Window({ url: url || 'https://chatgpt.com/' });
  win.document.body.innerHTML = html || '';
  win.document.execCommand = function () { return false; };
  return win;
}

async function startContent(html, stored, opts) {
  var win = page(html, opts && opts.url);
  var ext = fakeExt(stored, opts);
  var cs = Content.start({ core: core, settings: Settings, document: win.document, window: win, ext: ext, firstNumber: opts && 'firstNumber' in opts ? opts.firstNumber : 1 });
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
  assert.deepEqual(Settings.normalize({ customSites: ['https://ai.example.com/*', 'http://localhost/*', 'https://*/*', 'ai.example.com', 7] }).customSites,
    ['https://ai.example.com/*', 'http://localhost/*'], 'only exact site patterns are kept (#89)');
  assert.equal(Settings.normalize({ licenseKey: 5 }).licenseKey, '');
  assert.deepEqual(Settings.toSanitizerOptions({ redactEmails: false }), {
    redactEmails: false, redactInternalIps: true, entropyDetection: true, redactPersonalData: true, redactPhones: false,
    customPatterns: [], companyDomains: [], namesToMask: []
  });
  assert.deepEqual(Settings.toSanitizerOptions({ namesToMask: [' Acme Corp ', '', 7] }).namesToMask, ['Acme Corp', '7'], '#129');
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

var CHROME_ID = 'ijnbemfmajeojenchanlfcjkgoaidnde';

test('settings: the rating ask links each store\'s own review page and nothing for other ids (#108)', function () {
  assert.equal(Settings.ratingUrl(CHROME_ID), 'https://chromewebstore.google.com/detail/' + CHROME_ID + '/reviews');
  assert.equal(Settings.ratingUrl('ffeejigoapcghpmgmenjmkgomhljignc'), 'https://microsoftedge.microsoft.com/addons/detail/ffeejigoapcghpmgmenjmkgomhljignc');
  assert.equal(Settings.ratingUrl('pasteshield@craftleaf-studio'), 'https://addons.mozilla.org/firefox/addon/pasteshield/reviews/');
  assert.equal(Settings.ratingUrl('abcdefghijklmnopabcdefghijklmnop'), '');
  assert.equal(Settings.ratingUrl('constructor'), '');
  assert.equal(Settings.ratingUrl(undefined), '');
});

test('content: the 5th masked paste asks once for a rating; only a count is stored (#108)', async function () {
  var t = await startContent('<textarea id="box"></textarea>', {}, { id: CHROME_ID });
  var box = t.doc.getElementById('box');
  var gets = 0;
  var get = t.ext.storage.local.get;
  t.ext.storage.local.get = function (keys) { gets += 1; return get(keys); };
  for (var i = 1; i <= 4; i++) {
    paste(t.win, box, F.OPENAI_KEY);
    await wait(5);
    assert.equal(t.cs.notice.rate.hidden, true, 'no ask after mask ' + i);
  }
  assert.deepEqual(t.ext.store, { maskCount: 4 });
  assert.equal(gets, 4, 'counter writes reload no settings');
  paste(t.win, box, 'plain text, nothing to mask');
  await wait(5);
  assert.equal(t.ext.store.maskCount, 4, 'a paste with nothing masked does not count');
  paste(t.win, box, F.OPENAI_KEY);
  await wait(5);
  assert.equal(t.cs.notice.rate.hidden, false);
  assert.equal(t.cs.notice.rate.href, 'https://chromewebstore.google.com/detail/' + CHROME_ID + '/reviews');
  assert.equal(t.cs.notice.rate.target, '_blank');
  assert.equal(t.cs.notice.rate.rel, 'noopener noreferrer');
  assert.match(t.cs.notice.rate.textContent, /Rate it/);
  assert.deepEqual(t.ext.store, { maskCount: 5, ratingAsked: true });
  t.cs.notice.rate.addEventListener('click', function (e) { e.preventDefault(); });
  t.cs.notice.rate.click();
  assert.equal(t.cs.notice.rate.hidden, true, 'gone after a click');
  paste(t.win, box, F.OPENAI_KEY);
  await wait(5);
  assert.equal(t.cs.notice.rate.hidden, true, 'never again in this tab');
  assert.deepEqual(t.ext.store, { maskCount: 5, ratingAsked: true });
  await done(t);

  // another tab of the same browser reads that the ask was made; an unknown id (unpacked build) never asks or stores
  var asked = await startContent('<textarea id="box"></textarea>', { maskCount: 5, ratingAsked: true }, { id: CHROME_ID });
  for (var j = 0; j < 2; j++) {
    paste(asked.win, asked.doc.getElementById('box'), F.OPENAI_KEY);
    await wait(5);
    assert.equal(asked.cs.notice.rate.hidden, true);
  }
  await done(asked);
  var dev = await startContent('<textarea id="box"></textarea>', { maskCount: 4 }, { id: 'abcdefghijklmnopabcdefghijklmnop' });
  paste(dev.win, dev.doc.getElementById('box'), F.OPENAI_KEY);
  await wait(5);
  assert.equal(dev.cs.notice.rate.hidden, true);
  assert.deepEqual(dev.ext.store, { maskCount: 4 });
  await done(dev);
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

test('content: an administrator\'s policy wins over the user\'s settings and can hide "Paste original" (#109)', async function () {
  var t = await startContent('<textarea id="box"></textarea>', { redactEmails: false, allowPasteOriginal: true },
    { managed: { redactEmails: true, allowPasteOriginal: false, enabled: 'yes', customSites: ['https://x.example/*'] } });
  assert.equal(t.cs.settings().redactEmails, true, 'managed flag wins');
  assert.equal(t.cs.settings().enabled, true, 'a wrongly typed policy value is ignored');
  assert.deepEqual(t.cs.settings().customSites, [], 'sites need the user\'s own grant, never a policy');
  paste(t.win, t.doc.getElementById('box'), 'mail me at dev@corp.example ' + F.OPENAI_KEY);
  assert.equal(t.cs.notice.panel.hidden, false);
  assert.equal(t.cs.notice.original.hidden, true, 'secrets always go masked');
  t.ext.storage.managed.get = function () { return Promise.resolve({}); };
  t.ext.fireStorage('managed');
  await wait(0);
  assert.equal(t.cs.settings().redactEmails, false, 'a removed policy hands control back');
  await done(t);

  var failing = await startContent('<textarea></textarea>', { redactPhones: true }, { managedFails: true });
  assert.equal(failing.cs.settings().redactPhones, true, 'an unreadable policy leaves the user\'s settings');
  await done(failing);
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

  geo.cover = t.cs.notice.host;
  t.cs.layout();
  assert.equal(t.cs.revealed()[1].hidden, true, 'hidden under our own notice');
  geo.cover = null;
  t.cs.notice.dismiss.click();
  await wait(50);
  assert.equal(t.cs.revealed()[1].hidden, false, 'shown again once the notice closes (#169)');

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

test('content: the notice sits above the composer and its Send button, else below, else at the top (#97)', async function () {
  var t = await startContent('<textarea id="box"></textarea><button id="send" aria-label="Send">S</button>' +
    '<button id="far" type="submit">Go</button><button id="gone" type="submit">Hidden</button><textarea id="other"></textarea>' +
    '<p id="reply"></p>');
  var rect = function (el, top, left, width, height) {
    el.getBoundingClientRect = function () {
      return { top: top, left: left, width: width, height: height, bottom: top + height, right: left + width };
    };
  };
  var $ = function (id) { return t.doc.getElementById(id); };
  var n = t.cs.notice;
  var place = function () { return [n.panel.style.top, n.panel.style.bottom, n.panel.style.left, n.panel.style.right].join('|'); };
  rect(n.panel, 0, 0, 420, 130);
  // happy-dom lays nothing out: with no input on screen the notice keeps the top right
  paste(t.win, $('box'), ENV_TEXT);
  assert.equal(place(), '|||');
  // composer at the bottom right: just above it and the nearest Send button, from their left edge
  rect($('box'), 700, 300, 600, 40);
  rect($('send'), 705, 910, 30, 30);
  rect($('far'), 10, 10, 30, 30);
  rect($('gone'), -40, 10, 30, 30);
  paste(t.win, $('box'), ENV_TEXT);
  assert.equal(place(), 'auto|84px|300px|auto');
  await wait(70);
  assert.equal(place(), 'auto|84px|300px|auto', 'placed again once the text is in');
  // a Send button to the left and above the composer; a composer at the top: below both, kept inside the window
  rect($('box'), 30, -20, 600, 40);
  rect($('send'), 20, 700, 30, 30);
  rect($('far'), 900, 10, 30, 30);
  t.win.dispatchEvent(new t.win.Event('resize'));
  assert.equal(place(), '86px||16px|auto');
  rect($('box'), 30, 900, 600, 40);
  t.win.dispatchEvent(new t.win.Event('resize'));
  assert.equal(place(), '86px||588px|auto', 'never past the right edge');
  // a composer filling the window: the top
  rect($('box'), 20, 300, 600, 720);
  rect($('send'), -100, 0, 0, 0);
  t.win.dispatchEvent(new t.win.Event('resize'));
  assert.equal(place(), '||300px|auto');
  // a hidden notice is left alone on resize
  n.dismiss.click();
  rect($('box'), 700, 300, 600, 40);
  t.win.dispatchEvent(new t.win.Event('resize'));
  assert.equal(place(), '||300px|auto');
  // a target off screen falls back to the composer the user last focused; a copy notice has no target (#79)
  rect($('other'), 900, 0, 100, 20);
  paste(t.win, $('other'), ENV_TEXT);
  assert.equal(place(), '|||', 'a target below the window');
  $('box').focus();
  t.doc.getElementById('reply').textContent = 'Use <OPENAI_KEY_1>.';
  selectContents(t.win, t.doc.getElementById('reply'));
  copyEvent(t.win, t.doc.getElementById('reply'));
  assert.equal(place(), 'auto|84px|300px|auto', 'the copy notice goes above the composer');
  [[0, 0, 0, 20], [0, 0, 100, 0], [-50, 0, 100, 40]].forEach(function (r) {
    rect($('box'), r[0], r[1], r[2], r[3]);
    copyEvent(t.win, t.doc.getElementById('reply'));
    assert.equal(place(), '|||', 'a composer without a box or above the window: ' + r);
  });
  $('box').remove();
  copyEvent(t.win, t.doc.getElementById('reply'));
  assert.equal(place(), '|||', 'a composer gone from the page');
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

    // #129: up to the free names nothing waits for the licence; one more is a Pro rule and waits like the others
    net.hang = false;
    var t4 = await startContent('<textarea id="box"></textarea>', { licenseKey: KEYS.PRO, namesToMask: ['Ann', 'Bob', 'Cy'] }, opts);
    var box4 = t4.doc.getElementById('box');
    assert.equal(paste(t4.win, box4, 'Ann').defaultPrevented, true, 'free names are masked as pasted');
    assert.equal(box4.value, '<NAME_1>');
    t4.cs.applySettings({ licenseKey: KEYS.PRO, namesToMask: ['Ann', 'Bob', 'Cy', 'Dee'] });
    box4.value = '';
    paste(t4.win, box4, 'Ann and Dee');
    await t4.cs.held();
    assert.equal(box4.value, '<NAME_1> and Dee', 'still offline: the free names only');
    await done(t4);
  });
});

test('content: names to mask are masked for a free user and come back in the vault (#129)', async function () {
  var t = await startContent('<textarea id="box"></textarea>', { namesToMask: ['Jane Doe', 'Acme Corp'] });
  var box = t.doc.getElementById('box');
  paste(t.win, box, "Ask Acme Corp's Jane Doe about the renewal");
  assert.equal(box.value, "Ask <NAME_1>'s <NAME_2> about the renewal");
  assert.equal(t.cs.vault.restore('Write to <NAME_2> at <NAME_1>').restoredText, 'Write to Jane Doe at Acme Corp');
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

test('background: first install opens the settings page; the toolbar button has a popup (#120)', async function () {
  var ext = fakeExt({});
  Background.register(ext, gumroad.createFakeGumroad().fetch);
  assert.equal(await ext.listeners.installed[0]({ reason: 'update' }), false);
  assert.equal(ext.opened, 0);
  assert.deepEqual(ext.queried, [], 'an update injects nothing');
  assert.equal(await ext.listeners.installed[0]({ reason: 'install' }), true);
  assert.equal(ext.opened, 1);
  assert.equal(MANIFEST.action.default_popup, 'popup.html', 'action.onClicked never fires once a popup is set');
  var reply;
  assert.equal(ext.listeners.message[0]({ type: Background.MESSAGE }, {}, function (r) { reply = r; }), false);
  assert.deepEqual(reply, { error: 'refused' });
});

test('background: first install protects the AI chat tabs already open, then opens the welcome page (#119)', async function () {
  var ext = fakeExt({}, { tabs: [{ id: 1 }, { id: 2 }, { id: 3 }], refuse: [3] });
  assert.equal(await Background.onInstalled(ext, { reason: 'install' }), true);
  assert.deepEqual(ext.queried, [{ url: MANIFEST.content_scripts[0].matches }]);
  var isolated = ['sanitizer-core.js', 'settings.js', 'content.js'];
  assert.deepEqual(ext.injected, [[1, 'MAIN', ['page-clipboard.js']], [2, 'MAIN', ['page-clipboard.js']],
    [1, 'ISOLATED', isolated], [2, 'ISOLATED', isolated]], 'the page-world script first, as at document_start; nothing into a refusing tab');
  assert.deepEqual(ext.session.openTabs, { protected: 2, failed: 1 });
  assert.equal(ext.opened, 1);

  var none = fakeExt({});
  assert.deepEqual(await Background.protectOpenTabs(none), { protected: 0, failed: 0 });
  assert.deepEqual(await Background.protectOpenTabs(fakeExt({}, { tabsFail: true })), { protected: 0, failed: 1 },
    'tabs it cannot list may be unprotected: the welcome page asks for a reload');
  var noSession = fakeExt({}, { tabs: [{ id: 4 }], sessionFails: true });
  assert.equal(await Background.onInstalled(noSession, { reason: 'install' }), true, 'no session storage still opens the welcome page');
  assert.deepEqual(noSession.injected.map(function (i) { return i[0]; }), [4, 4]);
});

test('options: the welcome page says once whether the chat tabs open at install are protected (#119)', async function () {
  var ok = await startOptions({}, { session: { openTabs: { protected: 2, failed: 0 } } });
  assert.equal(await ok.ui.openTabs, T('tabsProtected'));
  assert.equal(ok.$('open-tabs').hidden, false);
  assert.equal(ok.$('open-tabs').getAttribute('role'), 'status');
  assert.deepEqual(ok.ext.session, {}, 'shown once');
  await ok.win.happyDOM.close();

  var some = await startOptions({}, { session: { openTabs: { protected: 1, failed: 1 } } });
  assert.equal(await some.ui.openTabs, T('tabsFailed'));
  await some.win.happyDOM.close();

  for (var opts of [{}, { session: { openTabs: { protected: 0, failed: 0 } } }, { sessionFails: true }]) {
    var quiet = await startOptions({}, opts);
    assert.equal(await quiet.ui.openTabs, '');
    assert.equal(quiet.$('open-tabs').hidden, true);
    await quiet.win.happyDOM.close();
  }
});

test('options: the welcome page links the editor extension in both stores once, except on a managed install (#145)', async function () {
  var o = await startOptions({});
  assert.equal(o.$('editors').hidden, false);
  assert.deepEqual([].map.call(o.$('editors').querySelectorAll('a'), function (a) { return [a.textContent, a.href, a.target, a.rel]; }), [
    ['VS Code Marketplace', 'https://marketplace.visualstudio.com/items?itemName=craftleaf-studio.pasteshield-ai-secret-sanitizer', '_blank', 'noopener'],
    ['Open VSX (Cursor, Windsurf, VSCodium)', 'https://open-vsx.org/extension/craftleaf-studio/pasteshield-ai-secret-sanitizer', '_blank', 'noopener']]);
  assert.equal(o.win.document.querySelectorAll('a[href*="marketplace.visualstudio.com"]').length, 1);
  await o.win.happyDOM.close();
  var team = await startOptions({}, { managed: { redactEmails: true } });
  assert.equal(team.$('editors').hidden, true);
  await team.win.happyDOM.close();
});

test('options: the welcome page copies a fake .env the engine masks into 4 placeholders (#132)', async function () {
  var masked = core.createVault().sanitize(SAMPLE_ENV, Settings.toSanitizerOptions(Settings.normalize({})));
  assert.deepEqual(masked.countsByCategory, { OPENAI_KEY: 1, AWS_ACCESS_KEY: 1, GITHUB_TOKEN: 1, DB_URI: 1 });
  var values = SAMPLE_ENV.split('\n').filter(function (l) { return l && l[0] !== '#'; }).map(function (l) { return l.slice(l.indexOf('=') + 1); });
  assert.equal(values.length, 4);
  values.forEach(function (v) { assert.ok(!masked.sanitizedText.includes(v), 'masked: ' + v); });

  var writes = [];
  var o = await startOptions({}, { clipboard: { writeText: function (t) { writes.push(t); return Promise.resolve(); } } });
  assert.equal(o.$('sample-chats').hidden, true);
  assert.equal(o.$('sample-text').value, SAMPLE_ENV);
  o.$('copySample').click();
  await wait(0);
  assert.deepEqual(writes, [SAMPLE_ENV]);
  assert.equal(o.$('sample-status').textContent, T('sampleCopied'));
  assert.equal(o.$('sample-status').getAttribute('role'), 'status');
  assert.deepEqual([].map.call(o.$('sample-status').querySelectorAll('a'), function (a) { return [a.textContent, a.href, a.target]; }),
    [['ChatGPT', 'https://chatgpt.com/', '_blank'], ['Claude', 'https://claude.ai/new', '_blank']]);
  assert.equal(o.$('sample-manual').hidden, true);
  assert.equal(o.$('sample-chats').hidden, false);
  assert.equal(o.$('sample-chats').querySelectorAll('a[target="_blank"][rel="noopener"]').length, Options.SAMPLE_CHATS.length);
  assert.equal(o.ext.store.enabled, undefined, 'copying saves no setting');
  await o.win.happyDOM.close();

  for (var clipboard of [{ writeText: function () { return Promise.reject(new Error('denied')); } }, {}, undefined]) {
    var off = await startOptions({}, { clipboard: clipboard });
    assert.equal(await off.ui.copySample(), false);
    assert.equal(off.$('sample-manual').hidden, false);
    assert.equal(off.win.document.activeElement, off.$('sample-text'));
    assert.equal(off.$('sample-text').readOnly, true);
    assert.equal(off.$('sample-text').selectionEnd - off.$('sample-text').selectionStart, SAMPLE_ENV.length, 'all of it selected');
    assert.equal(off.$('sample-status').textContent, T('sampleManual'));
    assert.equal(off.$('sample-chats').hidden, false);
    await off.win.happyDOM.close();
  }
});

test('options: the browser sample keeps the editor sample\'s fake values, and its chats are the built-in ones (#132)', function () {
  var src = fs.readFileSync(path.join(__dirname, '..', 'vscode-extension', 'extension.js'), 'utf8');
  var editor = new Function(src.match(/var SAMPLE_ENV = \[[\s\S]*?\]\.join\('\\n'\) \+ '\\n';/)[0] + ' return SAMPLE_ENV;')();
  var body = function (text) { return text.split('\n').filter(function (l) { return l[0] !== '#'; }).join('\n'); };
  assert.equal(body(SAMPLE_ENV), body(editor));
  assert.match(SAMPLE_ENV.split('\n')[0], /^# .*fake/);
  Options.SAMPLE_CHATS.forEach(function (chat) {
    assert.ok(Sites.BUILT_IN_HOSTS.indexOf(new URL(chat[1]).hostname) !== -1, chat[0] + ' is a protected chat');
  });
});

async function startOptions(stored, opts) {
  var win = new Window({ url: 'chrome-extension://pasteshield/options.html' });
  win.document.write(OPTIONS_HTML);
  var ext = fakeExt(stored, opts);
  var ui = Options.init({ document: win.document, ext: ext, core: core, settings: Settings, sites: Sites, clipboard: opts && opts.clipboard });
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

test('options: names to mask past the free ones offer Pro until a checked licence covers them (#129)', async function () {
  await h.withFetch(gumroad.createFakeGumroad().fetch, async function () {
    var o = await startOptions({ namesToMask: ['Acme Corp', 'Jane Doe'] });
    assert.equal(o.$('namesToMask').value, 'Acme Corp\nJane Doe');
    assert.equal(o.$('names-pro').hidden, true);
    o.$('namesToMask').value = 'Acme Corp\nJane Doe\n\nProject Falcon\nZoë Müller';
    await o.ui.save();
    assert.deepEqual(o.ext.store.namesToMask, ['Acme Corp', 'Jane Doe', 'Project Falcon', 'Zoë Müller']);
    assert.equal(o.$('names-pro').hidden, false);
    assert.equal(o.$('names-note').textContent, 'Without Pro only your first 3 names are masked; Pro masks all 4.');
    assert.match(o.$('names-pro').querySelector('a').href, /utm_content=browser_names/);
    o.$('licenseKey').value = KEYS.PRO;
    await o.ui.activate();
    assert.equal(o.$('names-pro').hidden, true);
    await o.ui.removeKey();
    assert.equal(o.$('names-pro').hidden, false);
    await o.win.happyDOM.close();

    var pro = await startOptions({ licenseKey: KEYS.PRO, namesToMask: ['A', 'B', 'C', 'D'] });
    assert.equal(pro.$('names-pro').hidden, true, 'a saved key is checked once');
    await pro.win.happyDOM.close();
    var bad = await startOptions({ licenseKey: KEYS.UNKNOWN, namesToMask: ['A', 'B', 'C', 'D'] });
    assert.equal(bad.$('names-pro').hidden, false);
    await bad.win.happyDOM.close();
  });

  var team = await startOptions({ namesToMask: ['mine'] }, { managed: { namesToMask: ['Client One'] } });
  assert.equal(team.$('namesToMask').value, 'Client One');
  assert.equal(team.$('namesToMask').disabled, true);
  assert.match(team.win.document.querySelector('label[for="namesToMask"]').textContent, /Set by your organization/);
  await team.ui.save();
  assert.deepEqual(team.ext.store.namesToMask, ['mine'], 'the administrator\'s list is never saved as the user\'s');
  await team.win.happyDOM.close();
});

test('options: settings an administrator set are shown locked and never saved (#109)', async function () {
  var o = await startOptions({ redactEmails: false, companyDomains: ['mine.example'] },
    { managed: { redactEmails: true, companyDomains: ['corp.example'], licenseKey: 'TEAM', allowPasteOriginal: false } });
  assert.equal(o.$('managed').hidden, false);
  assert.equal(o.$('redactEmails').checked, true);
  assert.equal(o.$('redactEmails').disabled, true);
  assert.match(o.$('redactEmails').closest('label').textContent, /Set by your organization/);
  assert.equal(o.$('companyDomains').value, 'corp.example');
  assert.equal(o.$('companyDomains').disabled, true);
  assert.match(o.win.document.querySelector('label[for="companyDomains"]').textContent, /Set by your organization/);
  assert.equal(o.$('licenseKey').disabled, true);
  assert.equal(o.$('activate').disabled, true);
  assert.equal(o.$('remove').disabled, true);
  assert.match(o.$('license-status').textContent, /organization set the licence key/);
  assert.equal(o.$('redactPhones').disabled, false);
  o.$('redactPhones').checked = true;
  o.$('redactPhones').dispatchEvent(new o.win.Event('change', { bubbles: true }));
  await wait(0);
  assert.equal(o.ext.store.redactPhones, true);
  assert.equal(o.ext.store.redactEmails, false, 'the user\'s own value stays underneath');
  assert.deepEqual(o.ext.store.companyDomains, ['mine.example']);
  assert.equal('licenseKey' in o.ext.store, false);
  await o.win.happyDOM.close();

  var flags = await startOptions({ licenseKey: 'K' }, { managed: { checkTyped: false } });
  assert.equal(flags.$('checkTyped').disabled, true);
  assert.equal(flags.$('activate').disabled, false, 'the user\'s own licence stays theirs');
  assert.match(flags.$('license-status').textContent, /A licence key is saved/);
  await flags.win.happyDOM.close();
  var none = await startOptions({}, { managedFails: true });
  assert.equal(none.$('managed').hidden, true);
  await none.win.happyDOM.close();
});

test('options: activating and removing a licence key', async function () {
  var fake = gumroad.createFakeGumroad();
  await h.withFetch(fake.fetch, async function () {
    var o = await startOptions({});
    o.$('activate').click();
    await wait(0);
    assert.equal(o.$('license-error').textContent, T(Options.REASONS.empty));

    o.$('licenseKey').value = ' ' + KEYS.UNKNOWN + ' ';
    var r = await o.ui.activate();
    assert.equal(r.valid, false);
    assert.equal(o.$('license-error').textContent, T(Options.REASONS.invalid));
    assert.equal(o.ext.store.licenseKey, undefined);

    o.$('licenseKey').value = KEYS.REFUNDED;
    await o.ui.activate();
    assert.equal(o.$('license-error').textContent, T(Options.REASONS.refunded));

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
    assert.equal(o.$('license-error').textContent, T(Options.REASONS.network_error));
    await o.win.happyDOM.close();
  });
  var fake = gumroad.createFakeGumroad();
  await h.withFetch(fake.fetch, async function () {
    var no = await startOptions({}, { firefox: true, consent: false });
    no.$('licenseKey').value = KEYS.PRO;
    assert.equal((await no.ui.activate()).reason, 'no_consent');
    assert.equal(no.$('license-error').textContent, T(Options.REASONS.no_consent));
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
  assert.equal(odd.$('license-error').textContent, T(Options.REASONS.invalid));
  await odd.win.happyDOM.close();
});

test('custom sites: a typed address becomes one exact site pattern (#89)', function () {
  assert.deepEqual(Sites.parse(' https://AI.Example.com/chat?x=1 '), { origin: 'https://ai.example.com', pattern: 'https://ai.example.com/*' });
  assert.deepEqual(Sites.parse('ai.example.com'), { origin: 'https://ai.example.com', pattern: 'https://ai.example.com/*' });
  assert.deepEqual(Sites.parse('http://localhost:3000/'), { origin: 'http://localhost:3000', pattern: 'http://localhost/*' });
  assert.deepEqual(Sites.parse(''), { error: 'empty' });
  assert.deepEqual(Sites.parse(null), { error: 'empty' });
  ['ftp://files.example.com', 'https://', 'https://[::1]/', 'https://*.example.com/', 'http://a b/'].forEach(function (bad) {
    assert.deepEqual(Sites.parse(bad), { error: 'invalid' }, bad);
  });
  assert.deepEqual(Sites.parse('https://claude.ai/new'), { error: 'built_in' });
  assert.deepEqual(Sites.parse('copilot.com'), { error: 'built_in' }, 'Copilot moved to copilot.com (#104)');
});

test('custom sites: sync registers both scripts for granted sites only and replaces older registrations (#89)', async function () {
  var ext = fakeExt({}, { granted: ['https://a.example/*'] });
  assert.deepEqual(await Sites.sync(ext, ['https://a.example/*', 'https://b.example/*']), ['https://a.example/*']);
  assert.deepEqual(ext.registered.map(function (r) { return [r.id, r.matches, r.world, r.persistAcrossSessions]; }), [
    [Sites.ISOLATED_ID, ['https://a.example/*'], undefined, true],
    [Sites.PAGE_ID, ['https://a.example/*'], 'MAIN', true]
  ]);
  ext.granted.add('https://b.example/*');
  await Sites.sync(ext, ['https://a.example/*', 'https://b.example/*']);
  assert.equal(ext.registered.length, 2, 'replaced, not added twice');
  assert.deepEqual(ext.registered[0].matches, ['https://a.example/*', 'https://b.example/*']);
  assert.deepEqual(await Sites.sync(ext), []);
  assert.deepEqual(ext.registered, []);

  var stored = fakeExt({ customSites: ['https://a.example/*', 'junk'], licenseKey: 'K' }, { granted: ['https://a.example/*'] });
  assert.deepEqual(await Sites.syncStored(stored), ['https://a.example/*']);
  stored.store.licenseKey = '';
  assert.deepEqual(await Sites.syncStored(stored), [], 'no licence key, no own sites');
  assert.deepEqual(await Sites.syncStored(fakeExt({ customSites: 'x', licenseKey: 'K' })), []);
  // #109: a licence key an administrator set keeps the user's own sites
  var team = { granted: ['https://a.example/*'], managed: { licenseKey: ' TEAM ' } };
  assert.deepEqual(await Sites.syncStored(fakeExt({ customSites: ['https://a.example/*'] }, team)), ['https://a.example/*']);
  team.managed = { licenseKey: 5 };
  assert.deepEqual(await Sites.syncStored(fakeExt({ customSites: ['https://a.example/*'] }, team)), []);
  assert.deepEqual(await Sites.syncStored(fakeExt({ customSites: ['https://a.example/*'] }, { managedFails: true })), []);
});

test('background: own AI sites are registered again on start, update and removed access (#89)', async function () {
  var ext = fakeExt({ customSites: ['https://a.example/*'], licenseKey: 'K' }, { granted: ['https://a.example/*'] });
  Background.register(ext, gumroad.createFakeGumroad().fetch, Sites);
  ext.listeners.startup[0]();
  await wait(0);
  assert.equal(ext.registered.length, 2);
  ext.granted.delete('https://a.example/*');
  ext.listeners.removed[0]({ origins: ['https://a.example/*'] });
  await wait(0);
  assert.equal(ext.registered.length, 0);
  ext.granted.add('https://a.example/*');
  ext.listeners.installed[1]({ reason: 'update' });
  await wait(0);
  assert.equal(ext.registered.length, 2);
  assert.deepEqual(await Background.resyncSites(fakeExt({ licenseKey: 'K', customSites: ['https://a.example/*'] }, { scriptingFails: true }), Sites), [],
    'a failing browser API never breaks the worker');
});

test('options: Pro users add and remove their own AI sites; the browser asks per site (#89)', async function () {
  var fake = gumroad.createFakeGumroad();
  await h.withFetch(fake.fetch, async function () {
    var none = await startOptions({});
    none.$('siteInput').value = 'ai.example.com';
    assert.equal(await none.ui.addSite(), false);
    assert.equal(none.$('sites-error').textContent, T(Options.SITE_REASONS.no_pro));
    assert.deepEqual(none.ext.requested, [], 'no permission prompt without a licence key');
    assert.match(none.win.document.querySelector('a[href*="utm_content=browser_custom_site"]').textContent, /own AI sites/);
    await none.win.happyDOM.close();

    var o = await startOptions({ licenseKey: KEYS.PRO });
    [['', 'empty'], ['ftp://x.example', 'invalid'], ['chatgpt.com', 'built_in']].forEach(function (c) {
      o.$('siteInput').value = c[0];
      o.$('addSite').click();
      assert.equal(o.$('sites-error').textContent, T(Options.SITE_REASONS[c[1]]));
    });
    o.$('siteInput').value = 'https://ai.example.com/chat';
    assert.equal(await o.ui.addSite(), true);
    assert.deepEqual(o.ext.requested, [['https://ai.example.com/*']]);
    assert.deepEqual(o.ext.store.customSites, ['https://ai.example.com/*']);
    assert.deepEqual(o.ext.registered[0].matches, ['https://ai.example.com/*']);
    assert.equal(o.$('siteInput').value, '');
    assert.match(o.$('sites-status').textContent, /now protects https:\/\/ai\.example\.com\. Reload its open tabs/);
    assert.equal(o.$('siteList').querySelector('code').textContent, 'https://ai.example.com');
    var calls = fake.calls.length;
    o.$('siteInput').value = 'localhost:8080';
    o.$('siteInput').dispatchEvent(new o.win.KeyboardEvent('keydown', { key: 'Enter' }));
    o.$('siteInput').dispatchEvent(new o.win.KeyboardEvent('keydown', { key: 'a' }));
    o.$('siteInput').dispatchEvent(new o.win.Event('change', { bubbles: true }));
    await wait(10);
    assert.deepEqual(o.ext.store.customSites, ['https://ai.example.com/*', 'https://localhost/*']);
    assert.equal(fake.calls.length, calls, 'the key is checked once per page');
    assert.equal(o.ext.store.siteInput, undefined, 'typing an address saves nothing');
    o.$('siteInput').value = 'ai.example.com';
    assert.equal(await o.ui.addSite(), false);
    assert.equal(o.$('sites-error').textContent, T(Options.SITE_REASONS.duplicate));

    o.$('siteList').querySelector('button[aria-label="Remove https://ai.example.com"]').click();
    await wait(0);
    assert.deepEqual(o.ext.store.customSites, ['https://localhost/*']);
    assert.equal(o.ext.granted.has('https://ai.example.com/*'), false, 'access is given back');
    assert.deepEqual(o.ext.registered[0].matches, ['https://localhost/*']);
    assert.equal(o.$('sites-status').textContent, 'Removed https://ai.example.com.');

    await o.ui.removeKey();
    assert.deepEqual(o.ext.registered, [], 'no licence key, nothing registered');
    assert.match(o.$('siteList').textContent, /off: no access or no Pro licence/);
    o.$('licenseKey').value = KEYS.PRO;
    await o.ui.activate();
    assert.deepEqual(o.ext.registered[0].matches, ['https://localhost/*'], 'activating registers the sites again');
    await o.win.happyDOM.close();
  });
});

test('options: a refused prompt, a refunded key, an unreachable Gumroad and a failing browser API (#89)', async function () {
  var fake = gumroad.createFakeGumroad();
  await h.withFetch(fake.fetch, async function () {
    var denied = await startOptions({ licenseKey: KEYS.PRO }, { grantSites: false });
    denied.$('siteInput').value = 'ai.example.com';
    assert.equal(await denied.ui.addSite(), false);
    assert.equal(denied.$('sites-error').textContent, T(Options.SITE_REASONS.denied));
    assert.equal(denied.ext.store.customSites, undefined);
    await denied.win.happyDOM.close();

    var refunded = await startOptions({ licenseKey: KEYS.REFUNDED });
    refunded.$('siteInput').value = 'ai.example.com';
    assert.equal(await refunded.ui.addSite(), false);
    assert.equal(refunded.$('sites-error').textContent, T(Options.SITE_REASONS.no_pro));
    assert.equal(refunded.ext.granted.size, 0, 'the access just granted is given back');
    await refunded.win.happyDOM.close();

    var refusedRefund = await startOptions({ licenseKey: KEYS.REFUNDED }, { grantSites: false });
    refusedRefund.$('siteInput').value = 'ai.example.com';
    assert.equal(await refusedRefund.ui.addSite(), false);
    assert.equal(refusedRefund.$('sites-error').textContent, T(Options.SITE_REASONS.no_pro));
    await refusedRefund.win.happyDOM.close();

    var noConsent = await startOptions({ licenseKey: KEYS.PRO }, { firefox: true, consent: false });
    noConsent.$('siteInput').value = 'ai.example.com';
    var before = fake.calls.length;
    assert.equal(await noConsent.ui.addSite(), false);
    assert.equal(fake.calls.length, before, 'Firefox without consent sends nothing');
    await noConsent.win.happyDOM.close();
    var consent = await startOptions({ licenseKey: KEYS.PRO }, { firefox: true });
    consent.$('siteInput').value = 'ai.example.com';
    assert.equal(await consent.ui.addSite(), true);
    await consent.win.happyDOM.close();

    var broken = await startOptions({ licenseKey: KEYS.PRO, customSites: ['https://old.example/*'] }, { scriptingFails: true });
    assert.match(broken.$('siteList').textContent, /off: no access/);
    broken.$('siteInput').value = 'ai.example.com';
    assert.equal(await broken.ui.addSite(), false);
    assert.equal(broken.$('sites-error').textContent, T(Options.SITE_REASONS.failed));
    await broken.ui.removeSite('https://old.example/*');
    assert.equal(broken.$('sites-status').textContent, 'Removed https://old.example.');
    broken.ext.permissions.remove = function () { return Promise.reject(new Error('no')); };
    await broken.ui.removeSite('https://ai.example.com/*');
    assert.equal(broken.$('sites-error').textContent, T(Options.SITE_REASONS.failed));
    await broken.win.happyDOM.close();
  });
  await h.withFetch(function () { return Promise.reject(new Error('offline')); }, async function () {
    var offline = await startOptions({ licenseKey: KEYS.PRO });
    offline.$('siteInput').value = 'ai.example.com';
    assert.equal(await offline.ui.addSite(), true, 'an unreachable Gumroad is not a wrong key (#68)');
    await offline.win.happyDOM.close();
  });
});

test('content: on an own AI site PasteShield masks only with Pro and says so once (#89)', async function () {
  var site = { url: 'https://ai.example.com/chat' };
  var stored = { customSites: ['https://ai.example.com/*'] };
  var t = await startContent('<textarea id="box"></textarea>', stored, site);
  var box = t.doc.getElementById('box');
  var e = paste(t.win, box, ENV_TEXT);
  assert.equal(e.defaultPrevented, false, 'passes through without Pro');
  await wait(70);
  assert.equal(t.cs.notice.status.textContent, Settings.describeSiteNeedsPro());
  t.cs.notice.dismiss.click();
  paste(t.win, box, ENV_TEXT);
  assert.equal(t.cs.notice.panel.hidden, true, 'the notice comes once per tab');
  await done(t);

  await h.withFetch(globalThis.fetch, async function () {
    var pro = await startContent('<textarea id="box"></textarea>', Object.assign({ licenseKey: KEYS.PRO }, stored), site);
    var proBox = pro.doc.getElementById('box');
    assert.equal(paste(pro.win, proBox, ENV_TEXT).defaultPrevented, true);
    assert.match(proBox.value, /<OPENAI_KEY_1>/);
    await done(pro);
  });
  var offline = await startContent('<textarea id="box"></textarea>', Object.assign({ licenseKey: KEYS.PRO }, stored),
    { url: site.url, fetch: function () { return Promise.reject(new Error('offline')); } });
  assert.equal(offline.cs.licenceUnchecked(), true);
  assert.equal(paste(offline.win, offline.doc.getElementById('box'), ENV_TEXT).defaultPrevented, true, 'fails open while Gumroad is unreachable (#68)');
  await done(offline);
  assert.equal(Settings.isCustomSite(Settings.normalize(stored), 'https://chatgpt.com/'), false);
});

var Page = require('../browser-extension/src/page-clipboard.js');

/** A copy or cut event as the browser makes it for the user (a page script cannot set isTrusted). */
function copyEvent(win, target, type, trusted) {
  var data = new win.DataTransfer();
  var e = new win.ClipboardEvent(type || 'copy', { clipboardData: data, bubbles: true, cancelable: true });
  if (trusted !== false) Object.defineProperty(e, 'isTrusted', { value: true });
  target.dispatchEvent(e);
  return { event: e, data: data };
}

function selectContents(win, el) {
  var range = win.document.createRange();
  range.selectNodeContents(el);
  var sel = win.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Two worlds over one happy-dom window: the page's Clipboard and the content script's own navigator.clipboard. */
function twoWorlds(t, opts) {
  var calls = { page: [], pageWrite: [], content: [] };
  function PageClipboard() {}
  PageClipboard.prototype.writeText = function (text) { calls.page.push(text); return Promise.resolve('page'); };
  if (!(opts && opts.noWrite)) PageClipboard.prototype.write = function (items) { calls.pageWrite.push(items); return Promise.resolve('page'); };
  var pageWin = {
    Clipboard: PageClipboard,
    CustomEvent: t.win.CustomEvent,
    addEventListener: t.win.addEventListener.bind(t.win),
    removeEventListener: t.win.removeEventListener.bind(t.win),
    dispatchEvent: t.win.dispatchEvent.bind(t.win),
    setTimeout: t.win.setTimeout.bind(t.win),
    clearTimeout: t.win.clearTimeout.bind(t.win)
  };
  var activation = { isActive: true };
  var contentClipboard = {
    fail: false,
    writeText: function (text) {
      calls.content.push(text);
      return contentClipboard.fail ? Promise.reject(new Error('denied')) : Promise.resolve();
    }
  };
  Object.defineProperty(t.win.navigator, 'clipboard', { value: contentClipboard, configurable: true });
  Object.defineProperty(t.win.navigator, 'userActivation', { value: activation, configurable: true });
  assert.equal(Page.install(pageWin, opts), true);
  return { calls: calls, page: new PageClipboard(), activation: activation, contentClipboard: contentClipboard };
}

function textItem(text, types) {
  return { types: types || ['text/plain', 'text/html'], getType: function () { return Promise.resolve({ text: function () { return Promise.resolve(text); } }); } };
}

test('content: after a reload, an old reply keeps its placeholder when a different key is pasted (#175)', async function () {
  var html = '<div id="chat"></div><textarea id="box"></textarea>';
  var otherKey = F.OPENAI_KEY.slice(0, -4) + 'Zq7W';
  var tokenIn = function (box) { return /<OPENAI_KEY_\d+>/.exec(box.value)[0]; };
  // [reply already in the page when key B is pasted, reply rendered after it]
  for (var late of [false, true]) {
    var first = await startContent(html, null, { firstNumber: undefined });
    paste(first.win, first.doc.getElementById('box'), 'OPENAI_API_KEY=' + F.OPENAI_KEY);
    var oldToken = tokenIn(first.doc.getElementById('box'));
    await done(first);

    var t = await startContent(html, null, { firstNumber: undefined });
    stubGeometry(t);
    var chat = t.doc.getElementById('chat');
    var box = t.doc.getElementById('box');
    var addReply = function (token) {
      var p = t.doc.createElement('p');
      p.textContent = 'use ' + token;
      chat.appendChild(p);
      return p;
    };
    var old = late ? null : addReply(oldToken);
    paste(t.win, box, 'OPENAI_API_KEY=' + otherKey);
    old = old || addReply(oldToken);
    var newToken = tokenIn(box);
    assert.notEqual(newToken, oldToken);
    var fresh = addReply(newToken);
    assert.equal(t.cs.reveal(old), 0, 'the old reply keeps its placeholder');
    assert.equal(t.cs.reveal(fresh), 1);
    assert.deepEqual(t.cs.revealed().map(function (s) { return s.value; }), [otherKey]);

    selectContents(t.win, old);
    assert.equal(copyEvent(t.win, old).event.defaultPrevented, false, 'copying the old reply changes nothing');
    selectContents(t.win, fresh);
    assert.equal(copyEvent(t.win, fresh).data.getData('text/plain'), 'use ' + otherKey);

    box.value = '';
    paste(t.win, box, 'OPENAI_API_KEY=' + otherKey);
    assert.equal(tokenIn(box), newToken, 'the same secret keeps one name within a page load');
    await done(t);
  }
});

test('settings: copies restore real values by default; the copy notice counts them (#79)', function () {
  assert.equal(Settings.normalize({}).restoreCopies, true);
  assert.equal(Settings.normalize({ restoreCopies: false }).restoreCopies, false);
  assert.equal(Settings.describeCopy(1), 'Copied with 1 real value (PasteShield, this device only).');
  assert.equal(Settings.describeCopy(2), 'Copied with 2 real values (PasteShield, this device only).');
});

test('content: copying or cutting a selection with this tab\'s placeholders copies the real values (#79)', async function () {
  var t = await startContent('<div id="chat"><p id="reply"></p></div><textarea id="box"></textarea><p id="plain">no tokens</p>');
  var box = t.doc.getElementById('box');
  var reply = t.doc.getElementById('reply');
  selectContents(t.win, reply);
  assert.equal(copyEvent(t.win, reply).event.defaultPrevented, false, 'empty vault: copy untouched');
  paste(t.win, box, ENV_TEXT);
  reply.textContent = 'Use <OPENAI_KEY_1>, not <UNKNOWN_KEY_2>.';
  selectContents(t.win, reply);
  var later = 0;
  reply.addEventListener('copy', function () { later += 1; });
  var c = copyEvent(t.win, reply);
  assert.equal(c.event.defaultPrevented, true);
  assert.equal(c.data.getData('text/plain'), 'Use ' + F.OPENAI_KEY + ', not <UNKNOWN_KEY_2>.');
  assert.equal(c.data.getData('text/html'), '', 'plain text only: no markup carries the value');
  assert.equal(later, 0, 'no page listener can read the data back');
  assert.equal(reply.textContent, 'Use <OPENAI_KEY_1>, not <UNKNOWN_KEY_2>.', 'the page keeps the placeholder');
  await wait(60);
  assert.equal(t.cs.notice.status.textContent, 'Copied with 1 real value (PasteShield, this device only).');
  assert.equal(t.cs.notice.original.hidden, true);

  var fake = copyEvent(t.win, reply, 'copy', false);
  assert.equal(fake.event.defaultPrevented, false, 'a script-made copy event gets nothing');
  assert.equal(fake.data.getData('text/plain'), '');
  var bare = new t.win.Event('copy', { bubbles: true, cancelable: true });
  Object.defineProperty(bare, 'isTrusted', { value: true });
  reply.dispatchEvent(bare);
  assert.equal(bare.defaultPrevented, false, 'no clipboardData');
  selectContents(t.win, t.doc.getElementById('plain'));
  assert.equal(copyEvent(t.win, t.doc.getElementById('plain')).event.defaultPrevented, false, 'no known placeholder');
  selectContents(t.win, reply);
  assert.equal(copyEvent(t.win, reply, 'cut').event.defaultPrevented, true, 'cut outside an input copies too');
  assert.equal(reply.textContent, 'Use <OPENAI_KEY_1>, not <UNKNOWN_KEY_2>.', 'and deletes nothing');

  // the masked paste in the input: copy and cut give real values; cut removes the selection
  box.value = 'A <OPENAI_KEY_1> B';
  box.setSelectionRange(2, 16);
  assert.equal(copyEvent(t.win, box).data.getData('text/plain'), F.OPENAI_KEY);
  assert.equal(copyEvent(t.win, box, 'cut').data.getData('text/plain'), F.OPENAI_KEY);
  assert.equal(box.value, 'A  B', 'cut without execCommand deletes through the input');
  var commands = [];
  t.doc.execCommand = function (name) { commands.push(name); return true; };
  box.value = '<OPENAI_KEY_1>';
  box.setSelectionRange(0, 14);
  copyEvent(t.win, box, 'cut');
  assert.deepEqual(commands, ['delete'], 'cut deletes as the editor does');

  await t.cs.applySettings({ restoreCopies: false });
  assert.equal(copyEvent(t.win, box).event.defaultPrevented, false, 'switched off');
  await done(t);
});

test('page world: the chat\'s Copy button gets real values written by the content script, never seen by the page (#79)', async function () {
  var t = await startContent('<textarea id="box"></textarea>');
  var w = twoWorlds(t, { waitMs: 30 });
  assert.equal(await w.page.writeText('plain text'), 'page', 'no placeholder: the original call');
  await w.page.writeText('KEY=<OPENAI_KEY_1>');
  assert.deepEqual(w.calls.page, ['plain text', 'KEY=<OPENAI_KEY_1>'], 'empty vault: nobody takes the copy');

  paste(t.win, t.doc.getElementById('box'), ENV_TEXT);
  var done1 = [];
  t.win.addEventListener(Page.DONE_EVENT, function (e) { done1.push(e.detail); });
  assert.equal(await w.page.writeText('KEY=<OPENAI_KEY_1> <UNKNOWN_KEY_2>'), undefined);
  assert.deepEqual(w.calls.content, ['KEY=' + F.OPENAI_KEY + ' <UNKNOWN_KEY_2>'], 'the content script wrote the real value');
  assert.equal(w.calls.page.length, 2, 'the page\'s own write is skipped');
  assert.equal(done1.join('').indexOf(F.OPENAI_KEY), -1, 'the page only learns ok');
  assert.deepEqual(JSON.parse(done1[0]), { id: '2', ok: true });
  await wait(60);
  assert.equal(t.cs.notice.status.textContent, 'Copied with 1 real value (PasteShield, this device only).');

  await w.page.writeText('<UNKNOWN_KEY_2>');
  assert.equal(w.calls.page.pop(), '<UNKNOWN_KEY_2>', 'unknown placeholders: the original call');
  w.activation.isActive = false;
  await w.page.writeText('<OPENAI_KEY_1>');
  assert.equal(w.calls.page.pop(), '<OPENAI_KEY_1>', 'without a user gesture the page gets no real value');
  w.activation.isActive = true;
  w.contentClipboard.fail = true;
  await w.page.writeText('<OPENAI_KEY_1>');
  assert.equal(w.calls.page.pop(), '<OPENAI_KEY_1>', 'a failed write falls back to the page\'s copy');
  w.contentClipboard.fail = false;

  // ClipboardItem writes: one item with text/plain is taken; anything else goes through
  var items = [textItem('x <OPENAI_KEY_1>')];
  assert.equal(await w.page.write(items), undefined);
  assert.equal(w.calls.content.pop(), 'x ' + F.OPENAI_KEY);
  assert.equal(w.calls.pageWrite.length, 0);
  await w.page.write([textItem('no tokens')]);
  await w.page.write([textItem('<OPENAI_KEY_1>', ['image/png'])]);
  await w.page.write([textItem('<OPENAI_KEY_1>'), textItem('<OPENAI_KEY_1>')]);
  await w.page.write(null);
  assert.equal(w.calls.pageWrite.length, 4, 'other writes call the original');
  w.contentClipboard.fail = true;
  await w.page.write(items);
  assert.equal(w.calls.pageWrite.length, 5, 'a failed write falls back');
  w.contentClipboard.fail = false;

  // a lost answer cannot hang the copy; replies for other offers and junk are ignored
  t.cs.stop();
  var hold = function (e) { e.preventDefault(); t.win.dispatchEvent(new t.win.CustomEvent(Page.DONE_EVENT, { detail: 'junk' })); t.win.dispatchEvent(new t.win.CustomEvent(Page.DONE_EVENT, { detail: '{"id":"0","ok":true}' })); };
  t.win.addEventListener(Page.COPY_EVENT, hold);
  await w.page.writeText('<OPENAI_KEY_1>');
  assert.equal(w.calls.page.pop(), '<OPENAI_KEY_1>', 'after the bound the page copies as before');
  t.win.removeEventListener(Page.COPY_EVENT, hold);
  await t.win.happyDOM.close();
});

test('page world: installs only where the Clipboard API exists; offers with bad details are ignored (#79)', async function () {
  assert.equal(Page.install({}), false);
  assert.equal(Page.install({ Clipboard: { prototype: {} } }), false);
  assert.equal(Page.parse('1'), null);
  assert.equal(Page.parse('null'), null);
  assert.equal(Page.parse('{'), null);
  var t = await startContent('<textarea id="box"></textarea>');
  var w = twoWorlds(t, { noWrite: true });
  assert.equal(typeof w.page.write, 'undefined', 'no write() to wrap');
  paste(t.win, t.doc.getElementById('box'), ENV_TEXT);
  ['{', 'null', '{"id":"1"}', '{"id":"1","text":5}'].forEach(function (detail) {
    var e = new t.win.CustomEvent(Page.COPY_EVENT, { detail: detail, cancelable: true });
    assert.equal(t.cs.onPageCopy(e), null, detail);
    assert.equal(e.defaultPrevented, false);
  });
  delete t.win.navigator.userActivation;
  Object.defineProperty(t.win.navigator, 'userActivation', { value: undefined, configurable: true });
  assert.equal(await w.page.writeText('<OPENAI_KEY_1>'), undefined, 'a browser without userActivation still copies');
  assert.equal(w.calls.content.pop(), F.OPENAI_KEY);
  await t.cs.applySettings({ restoreCopies: false });
  await w.page.writeText('<OPENAI_KEY_1>');
  assert.equal(w.calls.page.pop(), '<OPENAI_KEY_1>', 'switched off');
  await done(t);
});

// #80: dropped text and dropped or attached text files
function dragSupport(win) {
  // happy-dom's DragEvent drops dataTransfer and the drop point; the browser's keeps them
  win.DragEvent = class extends win.Event {
    constructor(type, init) {
      super(type, init);
      this.dataTransfer = init.dataTransfer;
      this.clientX = init.clientX;
      this.clientY = init.clientY;
    }
  };
}

function transfer(win, files, text) {
  var data = new win.DataTransfer();
  (files || []).forEach(function (f) { data.items.add(f); });
  if (text !== undefined) data.setData('text/plain', text);
  return data;
}

function drop(win, target, data) {
  var e = new win.DragEvent('drop', { dataTransfer: data, clientX: 5, clientY: 6, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}

function texts(files) {
  return Promise.all(Array.prototype.map.call(files, function (f) { return f.text(); }));
}

test('content: in Firefox the transfers the page reads are made by the page, so it can read their items (#80)', async function () {
  var win = page('<div id="zone"></div><div id="ed" contenteditable="true"></div>');
  dragSupport(win);
  var made = 0;
  win.wrappedJSObject = { DataTransfer: function () { made += 1; return new win.DataTransfer(); } };
  var cs = Content.start({ core: core, settings: Settings, document: win.document, window: win, ext: fakeExt(), firstNumber: 1 });
  await cs.ready;
  var t = { win: win, doc: win.document, cs: cs };
  var got = [];
  t.doc.getElementById('zone').addEventListener('drop', function (ev) { got.push(ev.dataTransfer.files[0]); ev.preventDefault(); });
  t.doc.getElementById('ed').addEventListener('drop', function (ev) { got.push(ev.dataTransfer.getData('text/plain')); ev.preventDefault(); });
  drop(win, t.doc.getElementById('zone'), transfer(win, [new win.File([ENV_TEXT], '.env')]));
  await wait(20);
  drop(win, t.doc.getElementById('ed'), transfer(win, [], F.OPENAI_KEY));
  assert.equal(made, 2, 'the masked file drop and the masked text drop');
  assert.match(await got[0].text(), /<OPENAI_KEY_1>/);
  assert.equal(got[1], '<OPENAI_KEY_1>');
  await done(t);
});

test('settings: drops and attachments are masked by default; the attach notice names the files (#80)', function () {
  assert.equal(Settings.normalize({}).maskFiles, true);
  assert.equal(Settings.normalize({ maskFiles: false }).maskFiles, false);
  assert.match(Settings.describeFiles(1, ['.env']), /^PasteShield masked 1 secret in \.env\. The AI gets a copy with placeholders/);
  assert.match(Settings.describeFiles(3, ['a.log', 'b.json']), /^PasteShield masked 3 secrets in a\.log, b\.json\./);
});

test('content: dropped text is masked like a paste, with "Drop original" (#80)', async function () {
  var t = await startContent('<textarea id="box"></textarea><div id="ed" contenteditable="true"><p id="p">x</p></div><p id="out">x</p>');
  dragSupport(t.win);
  var box = t.doc.getElementById('box');
  var e = drop(t.win, box, transfer(t.win, [], ENV_TEXT));
  assert.equal(e.defaultPrevented, true);
  assert.match(box.value, /OPENAI_API_KEY=<OPENAI_KEY_1>/, 'no page handler: typed in');
  assert.equal(box.value.indexOf(F.OPENAI_KEY), -1);
  assert.equal(t.cs.notice.original.textContent, 'Drop original');
  assert.equal(t.cs.notice.original.hidden, false);
  t.cs.notice.original.click();
  assert.ok(box.value.includes(F.OPENAI_KEY), '"Drop original" puts the real value back');
  assert.equal(t.cs.notice.panel.hidden, true);
  assert.equal(press(t.win, box).defaultPrevented, false, 'the next send keeps the dropped original (#103)');
  await wait(0);

  var ed = t.doc.getElementById('ed');
  var seen = [];
  ed.addEventListener('drop', function (ev) {
    seen.push([ev.dataTransfer.getData('text/plain'), ev.clientX, ev.clientY]);
    ev.preventDefault();
  });
  drop(t.win, t.doc.getElementById('p'), transfer(t.win, [], F.OPENAI_KEY));
  assert.deepEqual(seen, [['<OPENAI_KEY_1>', 5, 6]], 'the editor sees only our masked drop, at the same point');

  seen.length = 0;
  assert.equal(drop(t.win, ed, transfer(t.win, [], 'hello')).defaultPrevented, true, 'clean text: the page drops it');
  assert.deepEqual(seen, [['hello', 5, 6]]);
  assert.equal(drop(t.win, t.doc.getElementById('out'), transfer(t.win, [], F.OPENAI_KEY)).defaultPrevented, false, 'not an input');
  assert.equal(drop(t.win, box, transfer(t.win, [])).defaultPrevented, false, 'nothing to drop');
  var bare = new t.win.Event('drop', { bubbles: true, cancelable: true });
  box.dispatchEvent(bare);
  assert.equal(bare.defaultPrevented, false, 'no dataTransfer');
  await t.cs.applySettings({ maskFiles: false });
  assert.equal(drop(t.win, box, transfer(t.win, [], F.OPENAI_KEY)).defaultPrevented, false, 'switched off');
  await t.cs.applySettings({ enabled: false });
  assert.equal(drop(t.win, box, transfer(t.win, [], F.OPENAI_KEY)).defaultPrevented, false, 'PasteShield off');
  await done(t);
});

test('content: dropped text files reach the page masked; images, large and binary files go as they are (#80)', async function () {
  var t = await startContent('<div id="zone"></div><input id="up" type="file">');
  dragSupport(t.win);
  var zone = t.doc.getElementById('zone');
  var got = [];
  zone.addEventListener('drop', function (ev) {
    got.push(Array.prototype.slice.call(ev.dataTransfer.files));
    ev.preventDefault();
  });
  var env = new t.win.File([ENV_TEXT], '.env', { type: '', lastModified: 7 });
  var png = new t.win.File(['\x89PNG'], 'shot.png', { type: 'image/png' });
  var e = drop(t.win, zone, transfer(t.win, [env, png]));
  assert.equal(e.defaultPrevented, true);
  await wait(20);
  assert.equal(got.length, 1, 'the page gets one drop, ours');
  assert.deepEqual(got[0].map(function (f) { return f.name; }), ['.env', 'shot.png']);
  assert.equal(got[0][1], png, 'the image is untouched');
  assert.equal(got[0][0].lastModified, 7);
  var masked = (await texts(got[0]))[0];
  assert.match(masked, /^OPENAI_API_KEY=<OPENAI_KEY_1>\nDEBUG=true$/);
  await wait(60);
  assert.match(t.cs.notice.status.textContent, /^PasteShield masked 1 secret in \.env\./);
  assert.equal(t.cs.notice.original.textContent, 'Attach original');
  t.cs.notice.original.click();
  assert.equal(got.length, 2);
  assert.equal(got[1][0], env, '"Attach original" drops the original file');
  assert.equal(t.cs.notice.panel.hidden, true);

  got.length = 0;
  var bigShot = new t.win.File([new Uint8Array(5 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' });
  assert.equal(drop(t.win, zone, transfer(t.win, [png, bigShot])).defaultPrevented, true, 'no text file: the page drops them itself');
  assert.equal(got.length, 1);
  assert.equal(got[0][1], bigShot, 'a large image: untouched');
  got.length = 0;
  var clean = new t.win.File(['hello'], 'notes', { type: 'text/plain' });
  var binary = new t.win.File(['\u0000' + F.OPENAI_KEY], 'blob.txt', { type: '' });
  drop(t.win, zone, transfer(t.win, [clean, binary]));
  await wait(20);
  assert.equal(got.length, 1);
  assert.deepEqual([got[0][0], got[0][1]], [clean, binary], 'nothing to mask: the originals');
  var up = t.doc.getElementById('up');
  assert.equal(drop(t.win, up, transfer(t.win, [env])).defaultPrevented, false, 'a drop on a file input is left to its change');
  await done(t);
});

test('content: a file input hands the page masked copies; "Attach original" gives it the files picked (#80)', async function () {
  var t = await startContent('<input id="up" type="file" multiple><textarea id="box"></textarea>');
  var up = t.doc.getElementById('up');
  var heard = [];
  up.addEventListener('input', function () { heard.push('input'); });
  up.addEventListener('change', function () { heard.push('change ' + up.files.length); });
  var env = new t.win.File([ENV_TEXT], 'prod.env', { type: 'text/plain' });
  var log = new t.win.File(['token ' + F.GITHUB_PAT], 'app.log', { type: '' });
  up.files = transfer(t.win, [env, log]).files;
  up.dispatchEvent(new t.win.Event('input', { bubbles: true }));
  up.dispatchEvent(new t.win.Event('change', { bubbles: true }));
  assert.deepEqual(heard, [], 'the page waits for the masked files');
  await wait(20);
  assert.deepEqual(heard, ['input', 'change 2']);
  var now = await texts(up.files);
  assert.match(now[0], /<OPENAI_KEY_1>/);
  assert.equal(now.join('').indexOf(F.OPENAI_KEY), -1);
  assert.equal(now.join('').indexOf(F.GITHUB_PAT), -1);
  await wait(60);
  assert.match(t.cs.notice.status.textContent, /masked 2 secrets in prod\.env, app\.log\./);
  t.cs.notice.original.click();
  assert.equal(up.files[0], env);
  assert.deepEqual(heard.slice(2), ['input', 'change 2']);

  heard.length = 0;
  var png = new t.win.File(['\x89PNG'], 'shot.png', { type: 'image/png' });
  up.files = transfer(t.win, [png]).files;
  up.dispatchEvent(new t.win.Event('change', { bubbles: true }));
  assert.deepEqual(heard, ['change 1'], 'no text file: heard at once');
  heard.length = 0;
  var clean = new t.win.File(['hello'], 'a.txt', { type: '' });
  up.files = transfer(t.win, [clean]).files;
  up.dispatchEvent(new t.win.Event('change', { bubbles: true }));
  await wait(20);
  assert.deepEqual(heard, ['input', 'change 1']);
  assert.equal(up.files[0], clean, 'clean: the file picked');
  var box = t.doc.getElementById('box');
  box.dispatchEvent(new t.win.Event('input', { bubbles: true }));
  assert.equal(t.cs.onFileInput({ type: 'change', target: null }), null, 'no target');

  // an unreadable file and an input without files
  var fired = [];
  var odd = { tagName: 'INPUT', type: 'file', files: [{ name: 'gone.txt', size: 1, type: '', text: function () { return Promise.reject(new Error('gone')); } }],
    dispatchEvent: function (ev) { fired.push(ev.type); } };
  assert.equal(await t.cs.onFileInput({ type: 'change', target: odd, stopImmediatePropagation: function () {} }), false);
  assert.deepEqual(fired, ['input', 'change']);
  assert.equal(t.cs.onFileInput({ type: 'change', target: { tagName: 'INPUT', type: 'file', files: null } }), null);
  assert.equal(t.cs.onDrop({ target: box, dataTransfer: { files: null, getData: function () { return ''; } } }), null);
  await t.cs.applySettings({ maskFiles: false });
  heard.length = 0;
  up.files = transfer(t.win, [env]).files;
  up.dispatchEvent(new t.win.Event('change', { bubbles: true }));
  assert.deepEqual(heard, ['change 1'], 'switched off');
  await done(t);
});

test('content: secret files with no text type or extension are read and masked; binary ones go as they are (#84)', async function () {
  var t = await startContent('<input id="up" type="file" multiple>');
  var up = t.doc.getElementById('up');
  var got = [];
  up.addEventListener('change', function () { got.push(Array.prototype.slice.call(up.files)); });
  var aws = new t.win.File(['[default]\naws_access_key_id = ' + F.AWS_ACCESS_KEY + '\n'], 'credentials', { type: '' });
  var rsa = new t.win.File([F.PEM + '\n'], 'id_rsa', { type: 'application/octet-stream' });
  var npmrc = new t.win.File(['//registry.npmjs.org/:_authToken=' + F.NPM_TOKEN + '\n'], '.npmrc', { type: 'application/x-unknown' });
  var nul = new t.win.File(['\u0000' + F.OPENAI_KEY], 'core', { type: '' });
  var latin = new t.win.File([new Uint8Array([0xff, 0xfe, 0x41]), F.OPENAI_KEY], 'blob', { type: '' });
  up.files = transfer(t.win, [aws, rsa, npmrc, nul, latin]).files;
  up.dispatchEvent(new t.win.Event('change', { bubbles: true }));
  await wait(20);
  assert.equal(got.length, 1);
  var now = await texts(got[0]);
  assert.match(now[0], /aws_access_key_id = <AWS_ACCESS_KEY_1>/);
  assert.equal(now.slice(0, 3).join('').indexOf('TESTONLY'), -1, 'credentials, id_rsa and .npmrc are masked');
  assert.deepEqual([got[0][3], got[0][4]], [nul, latin], 'binary files of unknown type go as they are');
  await wait(60);
  assert.match(t.cs.notice.status.textContent, /in credentials, id_rsa, \.npmrc\./);
  await done(t);
});

test('content: a text file over 5 MB is held back until "Attach unchecked", by drop, attach or paste (#148)', async function () {
  var t = await startContent('<div id="zone"></div><input id="up" type="file" multiple><div id="ed" contenteditable="true"></div>');
  dragSupport(t.win);
  var zone = t.doc.getElementById('zone');
  var up = t.doc.getElementById('up');
  var ed = t.doc.getElementById('ed');
  var got = [];
  zone.addEventListener('drop', function (ev) {
    got.push(Array.prototype.slice.call(ev.dataTransfer.files));
    ev.preventDefault();
  });
  var big = new t.win.File(['GITHUB_TOKEN=' + F.GITHUB_PAT + '\n' + 'k'.repeat(5 * 1024 * 1024)], 'big.log', { type: '' });
  var env = new t.win.File([ENV_TEXT], '.env', { type: '' });
  assert.equal(drop(t.win, zone, transfer(t.win, [env, big])).defaultPrevented, true);
  await noticeSays(t, /^PasteShield held back big\.log:/);
  assert.equal(got.length, 0, 'the page gets nothing yet');
  assert.equal(t.cs.notice.status.textContent, 'PasteShield held back big.log: text files over 5 MB are too large to check for ' +
    'secrets. Attach unchecked sends it as it is, or attach a smaller part; the other files go with 1 secret masked.');
  assert.equal(t.cs.notice.original.textContent, 'Attach unchecked');
  assert.equal(t.cs.notice.original.hidden, false);
  t.cs.notice.original.click();
  assert.equal(got.length, 1);
  assert.equal(got[0][1], big, 'the large file as it is');
  assert.match((await texts([got[0][0]]))[0], /^OPENAI_API_KEY=<OPENAI_KEY_\d+>\n/, 'the .env still masked');
  assert.equal(t.cs.notice.panel.hidden, true);

  var heard = [];
  up.addEventListener('change', function () { heard.push(Array.prototype.slice.call(up.files)); });
  up.files = transfer(t.win, [big]).files;
  up.dispatchEvent(new t.win.Event('input', { bubbles: true }));
  up.dispatchEvent(new t.win.Event('change', { bubbles: true }));
  assert.equal(up.files.length, 0, 'nor can the page find it in the input');
  await noticeSays(t, /^PasteShield held back big\.log:/);
  assert.deepEqual(heard, []);
  assert.match(t.cs.notice.status.textContent, /^PasteShield held back big\.log: .* sends it as it is, or attach a smaller part\.$/);
  t.cs.notice.original.click();
  assert.equal(heard.length, 1);
  assert.equal(heard[0][0], big);

  var pasted = [];
  ed.addEventListener('paste', function (ev) {
    pasted.push(Array.prototype.slice.call(ev.clipboardData.files));
    ev.preventDefault();
  });
  var json = new t.win.File(['k'.repeat(5 * 1024 * 1024 + 1)], 'b.json', { type: 'application/json' });
  assert.equal(pasteFile(t.win, ed, [big, json]).defaultPrevented, true);
  await noticeSays(t, /^PasteShield held back big\.log, b\.json:/);
  assert.equal(pasted.length, 0);
  assert.match(t.cs.notice.status.textContent, /^PasteShield held back big\.log, b\.json: .* sends them as they are, or attach/);
  t.cs.notice.original.click();
  assert.deepEqual(pasted, [[big, json]]);
  assert.match(Settings.describeTooLarge(['a.log'], 2), /; the other files go with 2 secrets masked\.$/);
  await done(t);

  // an administrator who requires masking (#109) gets no way to send it unchecked
  t = await startContent('<div id="zone"></div>', {}, { managed: { allowPasteOriginal: false } });
  dragSupport(t.win);
  got.length = 0;
  t.doc.getElementById('zone').addEventListener('drop', function (ev) { got.push(ev); });
  drop(t.win, t.doc.getElementById('zone'), transfer(t.win, [big]));
  await noticeSays(t, /^PasteShield held back big\.log/);
  assert.match(t.cs.notice.status.textContent, /^PasteShield held back big\.log/);
  assert.equal(t.cs.notice.original.hidden, true);
  assert.equal(got.length, 0);
  await done(t);
});

test('content: masked copies from a folder pick keep their folder path in the page (#149)', async function () {
  var t = await startContent('<input id="up" type="file" webkitdirectory multiple>');
  Page.keepPaths(t.win);
  var up = t.doc.getElementById('up');
  var heard = [];
  up.addEventListener('change', function () {
    heard.push(Array.prototype.map.call(up.files, function (f) { return f.name + ' ' + f.webkitRelativePath; }));
  });
  var env = new t.win.File([ENV_TEXT], '.env', { type: '' });
  var app = new t.win.File(['console.log(1)'], 'app.js', { type: 'text/javascript' });
  Object.defineProperty(env, 'webkitRelativePath', { value: 'proj/.env' });
  Object.defineProperty(app, 'webkitRelativePath', { value: 'proj/app.js' });
  up.files = transfer(t.win, [env, app]).files;
  up.dispatchEvent(new t.win.Event('change', { bubbles: true }));
  await wait(20);
  assert.deepEqual(heard, [['.env proj/.env', 'app.js proj/app.js']]);
  assert.notEqual(up.files[0], env, 'the masked copy');
  assert.match(await up.files[0].text(), /<OPENAI_KEY_1>/);
  await wait(60);
  t.cs.notice.original.click();
  assert.equal(up.files[0], env, '"Attach original": the files picked');
  await done(t);
});

test('page world: keepPaths sets only folder paths it is given, in order (#149)', function () {
  var win = page('<input id="up" type="file" multiple>');
  Page.keepPaths(win);
  var up = win.document.getElementById('up');
  up.files = transfer(win, [new win.File(['a'], '.env'), new win.File(['b'], 'app.js')]).files;
  function send(target, detail) {
    target.dispatchEvent(new win.CustomEvent(Page.PATHS_EVENT, { detail: detail }));
  }
  send(up, JSON.stringify(['proj/.env', '', 'proj/extra']));
  send(up, JSON.stringify([null, 7]));
  send(up, JSON.stringify({ 0: 'x' }));
  send(up, 'not json');
  send(win, JSON.stringify(['x']));
  assert.deepEqual(Array.prototype.map.call(up.files, function (f) { return f.webkitRelativePath || ''; }), ['proj/.env', '']);
});

/** A paste of files copied in Finder or Explorer: the browser's clipboardData holds the files and maybe their names. */
function pasteFile(win, target, files, text) {
  var e = new win.ClipboardEvent('paste', { clipboardData: transfer(win, files, text), bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
}

test('content: a pasted text file reaches the page masked, with "Attach original"; images go as they are (#85)', async function () {
  var t = await startContent('<div id="ed" contenteditable="true"></div><p id="out">x</p>');
  var ed = t.doc.getElementById('ed');
  var got = [];
  ed.addEventListener('paste', function (ev) {
    got.push([Array.prototype.slice.call(ev.clipboardData.files), ev.clipboardData.getData('text/plain')]);
    ev.preventDefault();
  });
  var env = new t.win.File([ENV_TEXT], '.env', { type: '' });
  var e = pasteFile(t.win, ed, [env], '.env');
  assert.equal(e.defaultPrevented, true);
  assert.equal(got.length, 0, 'the page waits for the masked copy');
  await wait(20);
  assert.equal(got.length, 1, 'the page gets one paste, ours');
  assert.equal(got[0][1], '.env', 'the pasted text comes along');
  assert.match((await texts(got[0][0]))[0], /^OPENAI_API_KEY=<OPENAI_KEY_1>\nDEBUG=true$/);
  await wait(60);
  assert.match(t.cs.notice.status.textContent, /^PasteShield masked 1 secret in \.env\./);
  assert.equal(t.cs.notice.original.textContent, 'Attach original');
  t.cs.notice.original.click();
  assert.equal(got[1][0][0], env, '"Attach original" pastes the original file');

  got.length = 0;
  var clean = new t.win.File(['hello'], 'notes.txt', { type: '' });
  pasteFile(t.win, t.doc.getElementById('out'), [clean]);
  await wait(20);
  assert.equal(got.length, 0, 'not in the editor');
  pasteFile(t.win, ed, [clean]);
  await wait(20);
  assert.deepEqual([got[0][0][0], got[0][1]], [clean, ''], 'clean: the original file, pasted by us');
  var png = new t.win.File(['\x89PNG'], 'shot.png', { type: 'image/png' });
  assert.equal(pasteFile(t.win, ed, [png]).defaultPrevented, true, 'an image: the page handles the paste itself');
  assert.equal(got[1][0][0], png);
  assert.equal(t.cs.onPaste({ target: t.doc.getElementById('out'), clipboardData: { files: null, getData: function () { return ''; } } }), null, 'no files');
  await t.cs.applySettings({ maskFiles: false });
  got.length = 0;
  pasteFile(t.win, ed, [env]);
  assert.equal(got[0][0][0], env, 'switched off: the page gets the file at once');
  await done(t);
});

test('content: in Firefox a pasted file goes in through the page\'s view of the event; else the paste is stopped (#85)', async function () {
  var win = page('<textarea id="box"></textarea>');
  // Gecko's constructor drops clipboardData: the event gets an empty transfer of its own, whose items the page sees only
  // when added through wrappedJSObject; `mode` picks a transfer the page can read, a read-only one or a failing build
  var Native = win.ClipboardEvent;
  var mode = 'waived';
  var added = 0;
  win.ClipboardEvent = class extends Native {
    constructor(type, init) {
      if (mode === 'throw') throw new Error('Permission denied');
      super(type, Object.assign({}, init, { clipboardData: undefined }));
      var own = new win.DataTransfer();
      var add = own.items.add.bind(own.items);
      own.items.add = function () { added += 1; throw new Error('read-only'); };
      if (mode === 'waived') own.wrappedJSObject = { items: { add: add } };
      Object.defineProperty(this, 'clipboardData', { value: own });
    }
  };
  var cs = Content.start({ core: core, settings: Settings, document: win.document, window: win, ext: fakeExt(), firstNumber: 1 });
  await cs.ready;
  var t = { win: win, doc: win.document, cs: cs };
  var box = t.doc.getElementById('box');
  var heard = [];
  box.addEventListener('paste', function (ev) { heard.push(ev.clipboardData.files[0]); });
  var pasteEnv = function () {
    var e = new Native('paste', { clipboardData: transfer(win, [new win.File([ENV_TEXT], '.env', { type: '' })]), bubbles: true, cancelable: true });
    box.dispatchEvent(e);
    return e;
  };
  pasteEnv();
  await wait(40);
  assert.equal(heard.length, 1);
  assert.match(await heard[0].text(), /<OPENAI_KEY_1>/, 'the page reads the masked copy');

  mode = 'read-only';
  heard.length = 0;
  assert.equal(pasteEnv().defaultPrevented, true);
  await wait(80);
  assert.equal(heard.length, 0, 'the page never gets the file');
  assert.equal(added, 1);
  assert.match(t.cs.notice.status.textContent, /^PasteShield stopped the paste of \.env: this browser cannot paste a checked copy/);
  assert.equal(t.cs.notice.original.hidden, true);
  box.dispatchEvent(new Native('paste', { clipboardData: transfer(win, [new win.File(['hello'], 'a.txt', { type: '' })]), bubbles: true, cancelable: true }));
  await wait(20);
  assert.equal(heard.length, 0, 'a clean file is stopped too: it cannot be handed on either');
  t.cs.notice.dismiss.click();
  var big = new win.File(['k'.repeat(5 * 1024 * 1024 + 1)], 'big.log', { type: '' });
  box.dispatchEvent(new Native('paste', { clipboardData: transfer(win, [big]), bubbles: true, cancelable: true }));
  await noticeSays(t, /^PasteShield held back big\.log/);
  assert.match(t.cs.notice.status.textContent, /^PasteShield held back big\.log/);
  t.cs.notice.original.click();
  await wait(80);
  assert.equal(heard.length, 0, '"Attach unchecked" cannot hand it on either (#148)');
  assert.match(t.cs.notice.status.textContent, /^PasteShield stopped the paste of big\.log/);

  mode = 'throw';
  t.cs.notice.dismiss.click();
  pasteEnv();
  await wait(80);
  assert.equal(heard.length, 0, 'an error stops the paste too');
  assert.match(t.cs.notice.status.textContent, /^PasteShield stopped the paste of \.env/);
  await done(t);
});

test('content: a text file of exactly 5 MB is still masked, not held back (#148)', async function () {
  var t = await startContent('<div id="zone"></div>');
  dragSupport(t.win);
  var got = [];
  t.doc.getElementById('zone').addEventListener('drop', function (ev) { got.push(ev.dataTransfer.files[0]); ev.preventDefault(); });
  var head = 'GITHUB_TOKEN=' + F.GITHUB_PAT + '\n';
  var file = new t.win.File([head + 'plain line\n'.repeat(5 * 1024 * 1024 / 11 + 1).slice(0, 5 * 1024 * 1024 - head.length)], 'app.log', { type: '' });
  assert.equal(file.size, 5 * 1024 * 1024);
  drop(t.win, t.doc.getElementById('zone'), transfer(t.win, [file]));
  for (var i = 0; i < 200 && !got.length; i++) await wait(50);
  assert.equal(got.length, 1, 'the page receives the masked copy');
  assert.equal((await got[0].text()).indexOf(F.GITHUB_PAT), -1);
});

test('content: a large file of unknown type is judged by its first 64 KB: text is held back, binary goes as it is (#148)', async function () {
  var t = await startContent('<div id="zone"></div><input id="up" type="file" multiple><div id="ed" contenteditable="true"></div>');
  dragSupport(t.win);
  var zone = t.doc.getElementById('zone');
  var up = t.doc.getElementById('up');
  var ed = t.doc.getElementById('ed');
  var got = [];
  var take = function (list) { got.push(Array.prototype.slice.call(list)); };
  zone.addEventListener('drop', function (ev) { take(ev.dataTransfer.files); ev.preventDefault(); });
  up.addEventListener('change', function () { take(up.files); });
  ed.addEventListener('paste', function (ev) { take(ev.clipboardData.files); ev.preventDefault(); });
  var ways = [
    function (files) { drop(t.win, zone, transfer(t.win, files)); },
    function (files) { up.files = transfer(t.win, files).files; up.dispatchEvent(new t.win.Event('change', { bubbles: true })); },
    function (files) { pasteFile(t.win, ed, files); }
  ];
  var pad = 'k'.repeat(5 * 1024 * 1024);
  var make = function (parts, name, type) { return new t.win.File(parts.concat(pad), name, { type: type || '' }); };
  // the 64 KB cut falls inside the last of these characters
  var held = [make(['GITHUB_TOKEN=' + F.GITHUB_PAT + '\n'], 'nohup.out'), make(['x\n'], 'app.log.1', 'application/octet-stream'),
    make(['a' + '密'.repeat(30000)], 'catalina.out')];
  var gone = make(['x'], 'gone.out');
  gone.slice = function () { return { arrayBuffer: function () { return Promise.reject(new Error('gone')); } }; };
  var nul = make(['\u0000'], 'core.1');
  var latin = make([new Uint8Array([0xff, 0xfe, 0x41])], 'blob', 'application/octet-stream');
  for (var way of ways) {
    for (var file of held.concat(gone)) {
      got.length = 0;
      way([nul, file]);
      await wait(60);
      assert.equal(got.length, 0, file.name + ' waits');
      assert.match(t.cs.notice.status.textContent, new RegExp('^PasteShield held back ' + file.name + ': text files over 5 MB'));
      t.cs.notice.original.click();
      assert.deepEqual(got, [[nul, file]], 'Attach unchecked');
    }
    got.length = 0;
    way([nul, latin]);
    assert.equal(got.length, 0, 'the page waits for the check');
    await wait(60);
    assert.deepEqual(got, [[nul, latin]], 'binary files go as they are');
    assert.equal(t.cs.notice.panel.hidden, true, 'without a word');
  }
  await done(t);
});

function press(win, target, init) {
  var e = new win.KeyboardEvent('keydown', Object.assign({ key: 'Enter', bubbles: true, cancelable: true }, init));
  target.dispatchEvent(e);
  return e;
}

test('settings: typed text is checked at send by default; the send notices say how to send (#95)', function () {
  assert.equal(Settings.DEFAULTS.checkTyped, true);
  assert.equal(Settings.normalize({ checkTyped: false }).checkTyped, false);
  var one = { totalRedactions: 1, countsByCategory: { OPENAI_KEY: 1 } };
  assert.equal(Settings.describeSendMasking(one, 'enter'),
    'PasteShield masked 1 secret (OPENAI_KEY) before sending. Press Enter again to send the masked text.');
  assert.match(Settings.describeSendMasking({ totalRedactions: 2, countsByCategory: { A: 1, B: 1 } }, 'click'),
    /masked 2 secrets \(A, B\) before sending\. Click Send again/);
  assert.match(Settings.describeSendOriginal('enter'), /Press Enter to send it as it is/);
  assert.match(Settings.describeSendOriginal('click'), /Click Send to send it as it is/);
});

test('content: Enter with a typed secret is stopped once and the composer gets the masked text (#95)', async function () {
  var t = await startContent('<textarea id="box"></textarea>');
  var box = t.doc.getElementById('box');
  var sent = [];
  box.addEventListener('keydown', function (e) { if (e.key === 'Enter') sent.push(box.value); });
  box.value = 'my key ' + F.OPENAI_KEY;
  var e = press(t.win, box);
  assert.equal(e.defaultPrevented, true);
  assert.deepEqual(sent, [], 'the page never saw that Enter');
  assert.equal(box.value, 'my key <OPENAI_KEY_1>');
  await wait(70);
  assert.match(t.cs.notice.status.textContent, /masked 1 secret \(OPENAI_KEY\) before sending\. Press Enter again/);
  assert.equal(t.cs.notice.original.textContent, 'Keep original');
  assert.equal(press(t.win, box).defaultPrevented, false, 'masked text is not stopped again');
  assert.deepEqual(sent, ['my key <OPENAI_KEY_1>']);

  box.value = F.OPENAI_KEY;
  assert.equal(press(t.win, box, { shiftKey: true }).defaultPrevented, false, 'Shift+Enter is a new line');
  assert.equal(press(t.win, box, { altKey: true }).defaultPrevented, false);
  assert.equal(press(t.win, box, { isComposing: true }).defaultPrevented, false, 'IME composition');
  assert.equal(press(t.win, box, { keyCode: 229 }).defaultPrevented, false, 'IME commit');
  assert.equal(press(t.win, box, { key: 'a' }).defaultPrevented, false);
  assert.equal(box.value, F.OPENAI_KEY);
  box.value = '';
  assert.equal(press(t.win, box).defaultPrevented, false, 'nothing typed');
  assert.equal(press(t.win, t.doc.body).defaultPrevented, false, 'not in a composer');
  await done(t);
});

test('content: "Keep original" puts the typed secret back and the next send goes as typed (#95)', async function () {
  var t = await startContent('<div id="ed" contenteditable="true"><p id="p">token</p></div>');
  var ed = t.doc.getElementById('ed');
  var p = t.doc.getElementById('p');
  p.textContent = 'token ' + F.GITHUB_PAT;
  var pasted = [];
  ed.addEventListener('paste', function (ev) { pasted.push(ev.clipboardData.getData('text/plain')); });
  assert.equal(press(t.win, p).defaultPrevented, true, 'a key in a nested paragraph stops the whole editor');
  assert.equal(pasted.length, 1, 'the editor got the masked text through its paste handling');
  assert.equal(ed.innerText.indexOf(F.GITHUB_PAT), -1);
  assert.match(ed.innerText, /^token <GITHUB_TOKEN_1>$/);
  t.cs.notice.original.click();
  assert.ok(ed.innerText.includes(F.GITHUB_PAT));
  await wait(70);
  assert.match(t.cs.notice.status.textContent, /original text is back\. Press Enter to send it as it is/);
  assert.equal(t.cs.notice.original.hidden, true);
  assert.equal(press(t.win, ed).defaultPrevented, false, 'sent as typed');
  var submit = new t.win.Event('submit', { bubbles: true, cancelable: true });
  ed.dispatchEvent(submit);
  assert.equal(submit.defaultPrevented, false, 'the same send\'s form submit keeps the choice too');
  await wait(0);
  assert.equal(press(t.win, ed).defaultPrevented, true, 'only that one send');
  await done(t);
});

test('content: after "Paste original" the next send goes as it is, a key added later is still masked (#103)', async function () {
  var t = await startContent('<textarea id="box"></textarea>');
  var box = t.doc.getElementById('box');
  paste(t.win, box, 'key ' + F.OPENAI_KEY);
  t.cs.notice.original.click();
  box.value += ' please fix';
  assert.equal(press(t.win, box).defaultPrevented, false, 'the user chose the original, also after typing more');
  assert.equal(box.value, 'key ' + F.OPENAI_KEY + ' please fix');
  await wait(0);

  box.value = 'key ' + F.OPENAI_KEY;
  assert.equal(press(t.win, box).defaultPrevented, true, 'that send is over: the same key typed again is checked');
  box.value = 'fix';
  paste(t.win, box, ' and ' + F.AWS_ACCESS_KEY);
  t.cs.notice.original.click();
  box.value += ' ' + F.GITHUB_PAT;
  assert.equal(press(t.win, box).defaultPrevented, true, 'a new key typed after it is checked');
  assert.equal(box.value, 'fix and ' + F.AWS_ACCESS_KEY + ' <GITHUB_TOKEN_1>',
    'only the new key is masked, the kept ones stay');
  await wait(70);
  assert.match(t.cs.notice.status.textContent, /masked 1 secret \(GITHUB_TOKEN\) before sending/);
  assert.equal(press(t.win, box).defaultPrevented, false, 'then it goes out');
  await wait(0);
  assert.equal(press(t.win, box).defaultPrevented, true, 'a later send is checked again');
  await done(t);
});

test('content: a Send button click or form submit with a typed secret is stopped once (#95)', async function () {
  var t = await startContent('<form id="f"><textarea id="box"></textarea><button id="go" type="submit">Go</button></form>' +
    '<input id="q"><button id="send" aria-label="Send prompt"><svg id="icon"></svg></button><button id="other">Copy</button>');
  var box = t.doc.getElementById('box');
  var send = t.doc.getElementById('send');
  var clicks = 0;
  send.addEventListener('click', function () { clicks += 1; });
  assert.equal(t.doc.dispatchEvent(new t.win.MouseEvent('click', { bubbles: true, cancelable: true })), true, 'no element');
  send.click();
  assert.equal(clicks, 1, 'nothing typed anywhere yet');
  box.value = F.AWS_ACCESS_KEY;
  box.focus();
  t.doc.getElementById('other').click();
  var click = new t.win.MouseEvent('click', { bubbles: true, cancelable: true });
  t.doc.getElementById('icon').dispatchEvent(click);
  assert.equal(click.defaultPrevented, true);
  assert.equal(clicks, 1, 'the page never saw that click');
  assert.equal(box.value, '<AWS_ACCESS_KEY_1>');
  await wait(70);
  assert.match(t.cs.notice.status.textContent, /Click Send again/);
  send.click();
  assert.equal(clicks, 2);

  box.value = F.AWS_ACCESS_KEY;
  var submit = new t.win.Event('submit', { bubbles: true, cancelable: true });
  t.doc.getElementById('f').dispatchEvent(submit);
  assert.equal(submit.defaultPrevented, true);
  t.doc.getElementById('q').focus();
  t.doc.getElementById('q').value = F.AWS_ACCESS_KEY;
  var outside = new t.win.Event('submit', { bubbles: true, cancelable: true });
  t.doc.getElementById('f').dispatchEvent(outside);
  assert.equal(outside.defaultPrevented, false, 'the form does not hold the composer');
  t.doc.body.focus();
  t.doc.getElementById('q').remove();
  send.click();
  assert.equal(clicks, 3, 'the composer is gone');
  await done(t);
});

test('content: Perplexity\'s Send button, a plain button labelled Submit, is checked like Send (#105)', async function () {
  var t = await startContent('<div id="ed" contenteditable="true"></div><button id="go" type="button" aria-label="Submit">↑</button>' +
    '<div id="alt" role="button" aria-label="Submit query"></div>');
  var ed = t.doc.getElementById('ed');
  var clicks = 0;
  t.doc.getElementById('go').addEventListener('click', function () { clicks += 1; });
  ed.focus();
  ed.textContent = 'deploy with key ' + F.OPENAI_KEY;
  t.doc.getElementById('go').click();
  assert.equal(clicks, 0, 'the page never saw that click');
  assert.equal(ed.innerText, 'deploy with key <OPENAI_KEY_1>');
  ed.textContent = F.OPENAI_KEY;
  var click = new t.win.MouseEvent('click', { bubbles: true, cancelable: true });
  t.doc.getElementById('alt').dispatchEvent(click);
  assert.equal(click.defaultPrevented, true, 'a role=button labelled Submit too');
  await done(t);
});

test('content: Send checks the composer next to it, also one the page focused before the script ran (#102)', async function () {
  var win = page('<nav><input id="search"></nav><main><textarea id="hidden"></textarea><textarea id="box"></textarea>' +
    '<div id="ed" contenteditable="true"></div><button id="send" aria-label="Send prompt">S</button></main>');
  var box = win.document.getElementById('box');
  box.focus();
  var cs = Content.start({ core: core, settings: Settings, document: win.document, window: win, ext: fakeExt(), firstNumber: 1 });
  await cs.ready;
  var t = { win: win, doc: win.document, cs: cs };
  var send = t.doc.getElementById('send');
  var clicks = 0;
  send.addEventListener('click', function () { clicks += 1; });
  box.value = F.AWS_ACCESS_KEY;
  send.click();
  assert.equal(clicks, 0, 'no focusin ever came, the composer focused on load is checked');
  assert.equal(box.value, '<AWS_ACCESS_KEY_1>');

  // the last focus was a search box elsewhere: the composer holding text next to Send is checked
  box.value = '';
  var search = t.doc.getElementById('search');
  search.focus();
  search.value = 'deploy notes';
  var ed = t.doc.getElementById('ed');
  ed.textContent = 'key ' + F.AWS_ACCESS_KEY;
  send.click();
  assert.equal(clicks, 0);
  assert.equal(ed.textContent.includes(F.AWS_ACCESS_KEY), false);
  assert.equal(search.value, 'deploy notes');

  var onWindow = new t.win.Event('submit', { cancelable: true });
  t.win.dispatchEvent(onWindow);
  assert.equal(onWindow.defaultPrevented, false, 'not a form');
  ['search', 'hidden', 'box', 'ed'].forEach(function (id) { t.doc.getElementById(id).remove(); });
  send.click();
  assert.equal(clicks, 1, 'no composer on the page');
  await done(t);
});

test('content: the send check is off with its switch, with PasteShield off, and on own sites without Pro (#95)', async function () {
  var t = await startContent('<textarea id="box"></textarea>', { checkTyped: false });
  var box = t.doc.getElementById('box');
  box.value = F.OPENAI_KEY;
  assert.equal(press(t.win, box).defaultPrevented, false);
  await t.ext.storage.local.set({ checkTyped: true, enabled: false });
  await wait(0);
  assert.equal(press(t.win, box).defaultPrevented, false);
  await done(t);
  var s = await startContent('<textarea id="box"></textarea>', { customSites: ['https://ai.example.com/*'] },
    { url: 'https://ai.example.com/chat' });
  s.doc.getElementById('box').value = F.OPENAI_KEY;
  assert.equal(press(s.win, s.doc.getElementById('box')).defaultPrevented, false);
  await done(s);
});

// #120: the toolbar popup
async function startPopup(stored, url, opts) {
  var win = new Window({ url: 'chrome-extension://pasteshield/popup.html' });
  win.document.write(POPUP_HTML);
  var ext = fakeExt(stored, Object.assign({ tabs: url === undefined ? [] : [{ id: 7, url: url }] }, opts));
  var ui = Popup.init({ document: win.document, ext: ext, settings: Settings, sites: Sites });
  await ui.ready;
  var $ = function (id) { return win.document.getElementById(id); };
  return { win: win, ext: ext, ui: ui, $: $, text: function (id) { return $(id).hidden ? null : $(id).textContent; } };
}

test('popup: a chat tab shows its masked count from the tab, never a value; the switch turns masking off (#120)', async function () {
  var p = await startPopup({}, 'https://chatgpt.com/c/1', { tabStatus: { masked: 2, covered: true } });
  assert.deepEqual(p.ext.queried, [{ active: true, currentWindow: true }]);
  assert.deepEqual(p.ext.sentTo, [[7, { type: Popup.STATUS }]]);
  assert.equal(p.text('state'), 'Protected on chatgpt.com.');
  assert.equal(p.text('detail'), '2 secrets masked in this tab.');
  assert.equal(p.text('protect'), null);
  assert.equal(p.text('pro'), null);
  assert.equal(p.$('enabled').checked, true);
  assert.equal(p.$('enabled').disabled, false);
  assert.equal(p.text('enabled-managed'), null);
  p.$('enabled').checked = false;
  p.$('enabled').dispatchEvent(new p.win.Event('change'));
  assert.equal(p.ext.store.enabled, false);
  assert.equal(p.text('state'), T('popOff'));
  await wait(0);
  assert.equal(p.text('detail'), '2 secrets masked in this tab.');
  p.$('settings').click();
  assert.equal(p.ext.opened, 1);
  await p.win.happyDOM.close();

  // #128: with the switch off, a free user's built-in site never hears about a licence key, reopened or switched back
  // on while the tab still answers from before the change
  var off = await startPopup({ enabled: false }, 'https://chatgpt.com/c/1', { tabStatus: { masked: 1, covered: true } });
  assert.equal(off.text('state'), T('popOff'));
  assert.equal(off.text('detail'), '1 secret masked in this tab.');
  off.$('enabled').checked = true;
  off.$('enabled').dispatchEvent(new off.win.Event('change'));
  assert.equal(off.text('state'), 'Protected on chatgpt.com.');
  await wait(0);
  assert.equal(off.text('detail'), '1 secret masked in this tab.');
  await off.win.happyDOM.close();
  var none = await startPopup({ enabled: false }, 'https://claude.ai/new');
  assert.equal(none.text('state'), T('popOff'));
  assert.equal(none.text('detail'), null, 'off and no script in the tab: no reload request either');
  await none.win.happyDOM.close();

  assert.equal(T('popMaskedNone'), 'No secrets masked in this tab yet.');
  assert.equal(Settings.counted('popMasked', 1), '1 secret masked in this tab.');
  for (var [status, line] of [[undefined, T('popReload')], [null, T('popReload')], [{}, T('popReload')], [{ masked: 1, covered: false }, T('popNeedsPro')]]) {
    var q = await startPopup({}, 'https://claude.ai/new', status === undefined ? {} : { tabStatus: status });
    assert.equal(q.text('detail'), line, 'a tab without PasteShield yet (opened before the install) asks for a reload');
    assert.equal(q.text('state'), line === T('popNeedsPro') ? 'Not protected on claude.ai.' : 'Protected on claude.ai.');
    await q.win.happyDOM.close();
  }
});

test('popup: pages PasteShield cannot run on, and an administrator\'s switch (#120)', async function () {
  for (var url of [undefined, 'chrome://extensions/', 'not a url', 'http://[::1]/']) {
    var p = await startPopup({ enabled: false }, url, { managed: { enabled: true } });
    assert.equal(p.text('state'), T('popOther'), String(url));
    assert.equal(p.text('detail'), null);
    assert.deepEqual(p.ext.sentTo, []);
    assert.equal(p.$('enabled').checked, true);
    assert.equal(p.$('enabled').disabled, true, 'the policy wins and the switch is locked');
    assert.equal(p.text('enabled-managed'), 'Set by your organization');
    await p.win.happyDOM.close();
  }
});

test('popup: another site offers Pro, or for a Pro user one click to protect it (#120)', async function () {
  var free = await startPopup({}, 'https://ai.example.com/chat');
  assert.equal(free.text('state'), 'Not protected on ai.example.com.');
  assert.match(free.text('pro'), /Pro feature/);
  assert.match(free.$('buy').href, /^https:\/\/stardustdemo\.gumroad\.com\/l\/pasteshield-pro\?.*utm_content=popup_protect_site/);
  assert.equal(free.text('protect'), null);
  assert.deepEqual(free.ext.sentTo, [], 'no script runs there to ask');
  free.$('haveKey').click();
  assert.equal(free.ext.opened, 1);
  await free.win.happyDOM.close();

  var noKey = await startPopup({ customSites: ['https://ai.example.com/*'] }, 'https://ai.example.com/chat');
  assert.equal(noKey.text('state'), 'Off on ai.example.com: your own AI sites need Pro.');
  assert.notEqual(noKey.text('pro'), null);
  await noKey.win.happyDOM.close();

  var own = await startPopup({ customSites: ['https://ai.example.com/*'], licenseKey: 'K' }, 'https://ai.example.com/chat', { tabStatus: { masked: 0, covered: true } });
  assert.equal(own.text('state'), 'Protected on ai.example.com.');
  assert.equal(own.text('detail'), 'No secrets masked in this tab yet.');
  await own.win.happyDOM.close();

  var pro = await startPopup({ licenseKey: 'K' }, 'https://ai.example.com/chat');
  assert.equal(pro.text('protect'), 'Protect this site');
  assert.equal(pro.text('pro'), null);
  // the popup survives the prompt here; the background worker does the work in both cases
  Background.register(pro.ext, gumroad.createFakeGumroad().fetch, Sites);
  pro.ext.runtime.sendMessage = function (m) { return new Promise(function (r) { pro.ext.listeners.message[0](m, {}, r); }); };
  pro.$('protect').click();
  assert.deepEqual(pro.ext.requested, [['https://ai.example.com/*']], 'asked from the click itself');
  assert.equal(pro.ext.session.pendingSite, 'https://ai.example.com/*');
  assert.equal(pro.text('protect'), null);
  await wait(5);
  assert.equal(pro.text('detail'), 'PasteShield now protects https://ai.example.com. Reload this tab if it shows no masking.');
  assert.deepEqual(pro.ext.store.customSites, ['https://ai.example.com/*']);
  assert.equal(pro.ext.registered.length, 2);
  assert.deepEqual(pro.ext.injected.map(function (i) { return i.slice(0, 2); }), [[7, 'MAIN'], [7, 'ISOLATED']], 'the open tab is protected now');
  assert.equal('pendingSite' in pro.ext.session, false);
  await pro.win.happyDOM.close();

  var denied = await startPopup({ licenseKey: 'K' }, 'https://ai.example.com/chat', { grantSites: false });
  assert.equal(await denied.ui.protect(), T('popDenied'));
  await denied.win.happyDOM.close();
  for (var reply of [{ added: false }, undefined, new Error('no worker')]) {
    var failed = await startPopup({ licenseKey: 'K' }, 'http://intranet.example/chat', { sessionFails: true });
    failed.ext.runtime.sendMessage = function () { return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply); };
    assert.equal(await failed.ui.protect(), T('popFailed'));
    assert.equal(failed.text('detail'), T('popFailed'));
    await failed.win.happyDOM.close();
  }
});

test('background: adds the site the popup left once the browser grants it, one change at a time (#120)', async function () {
  var ext = fakeExt({ licenseKey: 'K', customSites: ['https://b.example/*'] }, { granted: ['https://b.example/*'], tabs: [{ id: 3 }] });
  assert.equal(await Background.addPendingSite(ext, Sites), false, 'nothing pending');
  ext.session.pendingSite = 'https://a.example/*';
  assert.equal(await Background.addPendingSite(ext, Sites), false, 'access not granted');
  assert.equal('pendingSite' in ext.session, false);
  Background.register(ext, gumroad.createFakeGumroad().fetch, Sites);
  ext.session.pendingSite = 'https://a.example/*';
  ext.granted.add('https://a.example/*');
  await ext.listeners.added[0]({ origins: ['https://a.example/*'] });
  assert.deepEqual(ext.store.customSites, ['https://b.example/*', 'https://a.example/*']);
  assert.deepEqual(ext.registered[0].matches, ['https://b.example/*', 'https://a.example/*']);
  assert.deepEqual(ext.queried.pop(), { url: ['https://a.example/*'] });
  assert.deepEqual(ext.injected, [[3, 'MAIN', Sites.PAGE_JS], [3, 'ISOLATED', Sites.ISOLATED_JS]]);

  ext.session.pendingSite = 'https://b.example/*';
  assert.equal(await Background.addPendingSite(ext, Sites), true, 'a site already listed is not added twice');
  assert.deepEqual(ext.store.customSites, ['https://b.example/*', 'https://a.example/*']);
  var noKey = fakeExt({}, { granted: ['https://a.example/*'], session: { pendingSite: 'https://a.example/*' } });
  assert.equal(await Background.addPendingSite(noKey, Sites), false, 'without a licence key nothing is registered');
  assert.equal(await Background.addPendingSite(fakeExt({}, { sessionFails: true }), Sites), false);

  var replies = [];
  ext.listeners.message[0]({ type: Background.ADD_SITE, pattern: 'https://a.example/*' }, {}, function (r) { replies.push(r); });
  ext.listeners.message[0]({ type: Background.ADD_SITE, pattern: 'https://c.example/*' }, {}, function (r) { replies.push(r); });
  await wait(5);
  assert.deepEqual(replies, [{ added: true }, { added: false }]);
  await new Promise(function (resolve) {
    noKey.storage.local.get = function () { return Promise.reject(new Error('storage gone')); };
    Background.register(noKey, gumroad.createFakeGumroad().fetch, Sites);
    noKey.listeners.message[0]({ type: Background.ADD_SITE, pattern: 'https://a.example/*' }, {}, function (r) { replies.push(r); resolve(); });
  });
  assert.deepEqual(replies[2], { added: false });

  var serial = Background.queue();
  var order = [];
  serial(function () { return wait(5).then(function () { order.push(1); throw new Error('x'); }); }).catch(function () {});
  assert.equal(await serial(function () { order.push(2); return 'next'; }), 'next', 'a failed change does not stop the next');
  assert.deepEqual(order, [1, 2]);
});

test('content: tells the popup how many secrets this tab masked and whether its site is covered, nothing else (#120, #128)', async function () {
  var t = await startContent('<textarea id="box"></textarea>');
  var reply = null;
  var answer = function (r) { reply = r; };
  assert.equal(t.ext.listeners.message.length, 1);
  assert.equal(t.cs.onStatus(null, {}, answer), false);
  assert.equal(t.cs.onStatus({ type: 'other' }, {}, answer), false);
  assert.equal(reply, null);
  t.cs.onStatus({ type: Content.STATUS_MESSAGE }, {}, answer);
  assert.deepEqual(reply, { masked: 0, covered: true });
  paste(t.win, t.doc.getElementById('box'), ENV_TEXT);
  t.cs.onStatus({ type: Content.STATUS_MESSAGE }, {}, answer);
  assert.deepEqual(reply, { masked: 1, covered: true });
  await done(t);
  assert.equal(t.ext.listeners.message.length, 0, 'stop removes the listener');

  var own = await startContent('', { customSites: ['https://ai.example.com/*'] }, { url: 'https://ai.example.com/' });
  own.cs.onStatus({ type: Content.STATUS_MESSAGE }, {}, answer);
  assert.deepEqual(reply, { masked: 0, covered: false }, 'an own site without Pro is off');
  await done(own);
});

// #205: the interface in each language
var SRC_DIR = path.join(__dirname, '..', 'browser-extension', 'src');

/** Every text and aria-label under `root`, whitespace collapsed. */
function shownTexts(win, root) {
  var out = [];
  var walker = win.document.createTreeWalker(root, win.NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) out.push(walker.currentNode.textContent.trim());
  root.querySelectorAll('[aria-label]').forEach(function (el) { out.push(el.getAttribute('aria-label')); });
  return out.filter(Boolean);
}

/** The English pieces of each message that has another text in `locale`. */
function englishPieces(locale) {
  var pieces = new Set();
  Object.keys(MESSAGES.en).forEach(function (key) {
    MESSAGES.en[key].message.split(/\{\d\}/).forEach(function (part) {
      if (/[a-z]{2}.* .*[a-z]{2}/i.test(part) && !MESSAGES[locale][key].message.includes(part.trim())) pieces.add(part.trim());
    });
  });
  return pieces;
}

test('languages: every message is used, every used key exists, and English pages keep the text in their HTML (#205)', async function () {
  var sources = ['settings.js', 'content.js', 'popup.js', 'options.js', 'popup.html', 'options.html'].map(function (f) {
    return fs.readFileSync(path.join(SRC_DIR, f), 'utf8');
  }).join('\n') + fs.readFileSync(path.join(SRC_DIR, '..', 'manifest.json'), 'utf8') + '__MSG_extNameFirefox__';
  Object.keys(MESSAGES.en).forEach(function (key) {
    var name = key.replace(/One$/, '');
    assert.ok(["'" + key + "'", '"' + key + '"', "'" + name + "'", '__MSG_' + key + '__'].some(function (use) { return sources.includes(use); }), key + ' is used');
  });
  for (var [html, start] of [[OPTIONS_HTML, startOptions], [POPUP_HTML, startPopup]]) {
    var plain = new Window();
    plain.document.write(html);
    var o = await start({});
    plain.document.querySelectorAll('[data-i18n]').forEach(function (el, i) {
      var key = el.getAttribute('data-i18n');
      assert.ok(MESSAGES.en[key], key);
      var marks = MESSAGES.en[key].message.match(/\{\d\}/g) || [];
      assert.equal(marks.length, el.children.length, key + ' places each child element');
      assert.equal(o.win.document.querySelectorAll('[data-i18n]')[i].textContent, el.textContent, key);
    });
    plain.document.querySelectorAll('[data-i18n-label]').forEach(function (el) {
      assert.equal(el.getAttribute('aria-label'), T(el.getAttribute('data-i18n-label')));
    });
    await plain.happyDOM.close();
    await o.win.happyDOM.close();
  }
});

test('languages: popup, settings and notice show no English in zh_CN, ja and de (#205)', async function () {
  try {
    for (var locale of LOCALES.slice(1)) {
      var pieces = englishPieces(locale);
      var clean = function (win, root, where) {
        shownTexts(win, root).forEach(function (text) {
          pieces.forEach(function (piece) { assert.ok(!text.includes(piece), locale + ' ' + where + ': ' + text); });
        });
      };
      var o = await startOptions({ customSites: ['https://ai.example.com/*'], namesToMask: ['a', 'b', 'c', 'd'] }, { locale: locale, session: { openTabs: { protected: 1 } } });
      await o.ui.openTabs;
      await o.ui.copySample();
      await o.ui.activate();
      assert.equal(o.win.document.documentElement.lang, MESSAGES[locale].htmlLang.message);
      clean(o.win, o.win.document.body, 'settings');
      assert.equal(o.$('sample-status').querySelectorAll('a').length, 2, locale + ': the copied line links ChatGPT and Claude');
      assert.match(o.$('siteList').textContent, /https:\/\/ai\.example\.com/);
      await o.win.happyDOM.close();

      var p = await startPopup({ customSites: ['https://ai.example.com/*'] }, 'https://ai.example.com/', { locale: locale });
      clean(p.win, p.win.document.body, 'popup');
      assert.match(p.text('state'), /ai\.example\.com/);
      assert.ok(p.$('pro').contains(p.$('buy')) && p.$('pro').contains(p.$('haveKey')), 'both Pro controls stay in the line');
      await p.win.happyDOM.close();

      var t = await startContent('<textarea id="ed"></textarea>', {}, { locale: locale });
      paste(t.win, t.doc.getElementById('ed'), ENV_TEXT);
      await wait(150);
      clean(t.win, t.cs.notice.panel, 'notice');
      assert.match(t.cs.notice.status.textContent, /PasteShield.*1.*OPENAI_KEY/);
      assert.equal(t.cs.notice.panel.lang, MESSAGES[locale].htmlLang.message);
      await done(t);
    }
    Settings.useLanguage(fakeExt({}, { locale: 'ja' }));
    assert.doesNotMatch(Settings.describeTooLarge(['a.log'], 2), /。 /, 'no space after a Japanese full stop');
  } finally {
    Settings.useLanguage(fakeExt({}));
  }
});

test('languages: a tab left from before an extension update still masks and says so when i18n throws (#205)', async function () {
  var t = await startContent('<textarea id="ed"></textarea>', {});
  t.ext.i18n.getMessage = function () { throw new Error('Extension context invalidated.'); };
  var ed = t.doc.getElementById('ed');
  var e = paste(t.win, ed, ENV_TEXT);
  await wait(150);
  assert.equal(e.defaultPrevented, true);
  assert.match(ed.value, /<OPENAI_KEY_1>/);
  assert.match(t.cs.notice.status.textContent, /masked 1 secret/);
  for (var say of [function () { return Settings.describeFiles(1, ['a']); }, function () { return Settings.describeTooLarge(['a'], 1); }, function () { return Settings.describeTooLarge(['a', 'b'], 0); },
    function () { return Settings.describeBlockedPaste(['a']); }, function () { return Settings.describeCopy(2); }, Settings.describeSiteNeedsPro,
    function () { return Settings.describeSendMasking({ totalRedactions: 2, countsByCategory: { A: 2 } }, 'click'); }, function () { return Settings.describeSendOriginal('enter'); },
    function () { return Settings.describeMasking({ totalRedactions: 0 }, { licenceUnchecked: true }); }]) assert.ok(say());
  var used = fs.readFileSync(path.join(SRC_DIR, 'content.js'), 'utf8').match(/Settings\.t\('\w+'/g).map(function (u) { return u.slice(12, -1); });
  assert.deepEqual(used.filter(function (key) { return Settings.NOTICE_KEYS.indexOf(key) === -1; }), [], 'every notice text is read at the start');
  await done(t);
  Settings.useLanguage(fakeExt({}));
});
