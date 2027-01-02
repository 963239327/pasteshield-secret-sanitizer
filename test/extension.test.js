'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var cp = require('node:child_process');

var h = require('./helpers/harness');
var F = require('./helpers/fixtures');
var gumroad = require('./helpers/fake-gumroad');
var fv = require('./helpers/fake-vscode');
var GitDiff = require('../bin/git-diff');

// An empty home folder, so the agents and MCP configs on the machine running the tests never show up (#133, #134).
process.env.HOME = process.env.USERPROFILE = h.scratchDir('home');
['CODEX_HOME', 'COPILOT_HOME', 'XDG_CONFIG_HOME', 'APPDATA'].forEach(function (k) { delete process.env[k]; });

var KEYS = gumroad.KEYS;
var LICENSE_KEY = 'pasteshield.proLicenseKey';
var COUNT_KEY = 'pasteshield.totalProtectedCount';
var MILESTONE_KEY = 'pasteshield.lastMilestoneShown';
var RATING_KEY = 'pasteshield.ratingAskAt';
var RATING_MASK_KEY = 'pasteshield.ratingMaskAskAt';
var FIRST_SEEN_KEY = 'pasteshield.firstSeenDay';
// The rating ask comes before the Pro offer (#121): milestone tests start from a user who was asked already.
var RATED = { [RATING_KEY]: 0 };
var SCRATCH = h.scratchDir('extension');
var SECRET_TEXT = 'key = "' + F.OPENAI_KEY + '"\n';
var FIVE_SECRETS = [F.OPENAI_KEY, F.AWS_ACCESS_KEY, F.GITHUB_PAT, F.STRIPE_KEY, F.SLACK_TOKEN].join('\n');

/**
 * Activates a fresh copy of the extension. `opts.key` is a saved license key, checked with the fake Gumroad API.
 * Placeholders count from 1 unless `opts.randomNumbers`.
 */
async function start(setup, opts) {
  opts = opts || {};
  var vscode = fv.createVscode(setup);
  var ext = fv.loadExtension(vscode);
  var context = fv.createContext(opts.globalState, opts.secrets, opts.failSecrets);
  if (opts.key) context.store.set(LICENSE_KEY, opts.key);
  await h.withFetch(opts.fetch || gumroad.createFakeGumroad().fetch, async function () {
    if (opts.randomNumbers) ext.activate(context);
    else h.countFromOne(function () { ext.activate(context); });
    await fv.settle();
    await fv.settle();
  });
  return { vscode: vscode, ext: ext, context: context };
}

function folder(name, files) {
  var dir = path.join(SCRATCH, name);
  fs.mkdirSync(dir, { recursive: true });
  h.writeTree(dir, files || {});
  return dir;
}

function uri(p) {
  return { fsPath: p, scheme: 'file' };
}

/** Puts a secret into the session vault by copying it, and returns its placeholder. */
var NO_OFFER = { 'pasteshield.persistVaultOffer': 'never' };

async function vaultSecret(app) {
  var saved = app.vscode.window.activeTextEditor;
  app.vscode.window.activeTextEditor = fv.createEditor(SECRET_TEXT);
  await app.vscode.run('pasteshield.copySanitizedSelection');
  app.vscode.window.activeTextEditor = saved;
  app.vscode.shown.info.length = 0;
  return app.vscode.clipboard.text.match(/<[A-Z_]+_1>/)[0];
}

test('activate registers every command, the hover provider and a status bar item', async function () {
  var app = await start();
  assert.equal(app.context.subscriptions.length, 21);
  assert.match(app.vscode.window.statusBar.text, /^\$\(shield\) PasteShield$/);
  assert.match(app.vscode.window.statusBar.tooltip, /Free Tier/);
  assert.equal(app.vscode.window.statusBar.visible, true);
  assert.equal(app.ext.deactivate(), undefined);
});

test('a saved license key is checked on start: valid keeps Pro, invalid is removed, a network error keeps it', async function () {
  var pro = await start({}, { key: KEYS.PRO });
  assert.match(pro.vscode.window.statusBar.text, /PasteShield Pro/);
  assert.match(pro.vscode.window.statusBar.tooltip, /Pro Unlocked/);
  assert.equal(pro.context.store.get(LICENSE_KEY), KEYS.PRO);

  var bad = await start({}, { key: KEYS.UNKNOWN });
  assert.equal(bad.context.store.get(LICENSE_KEY), '');

  var offline = await start({}, {
    key: KEYS.PRO,
    fetch: function () { return Promise.reject(new Error('offline')); }
  });
  assert.equal(offline.context.store.get(LICENSE_KEY), KEYS.PRO);
  assert.doesNotMatch(offline.vscode.window.statusBar.text, /Pro/);
});

test('a saved key that could not be checked at startup unlocks Pro once Gumroad answers (#14)', async function () {
  var offline = function () { return Promise.reject(new Error('offline')); };
  var app = await start({ editor: fv.createEditor(SECRET_TEXT) }, { key: KEYS.PRO, fetch: offline, globalState: { [COUNT_KEY]: 9 } });
  assert.doesNotMatch(app.vscode.window.statusBar.text, /Pro/);

  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(app.context.store.get(COUNT_KEY), 10);
  assert.equal(app.vscode.shown.info.length, 1, 'a buyer with a saved key gets no upgrade nudge');

  app.vscode.answers.info.push(undefined);
  await app.vscode.run('pasteshield.initTeamPolicy');
  assert.match(app.vscode.shown.info.pop(), /Team \.pasteshield\.json Policy .* unlocks/, 'still offline: the offer shows');
  assert.equal(app.context.store.get(LICENSE_KEY), KEYS.PRO);

  var api = gumroad.createFakeGumroad();
  await h.withFetch(api.fetch, async function () {
    await Promise.all([app.vscode.run('pasteshield.initTeamPolicy'), app.vscode.run('pasteshield.initTeamPolicy')]);
  });
  assert.equal(api.calls.length, 1, 'concurrent Pro commands share one check');
  assert.equal(app.vscode.shown.documents.length, 2);
  assert.match(app.vscode.shown.documents[0].content, /INTERNAL_TICKET_TOKEN/);
  assert.match(app.vscode.window.statusBar.text, /PasteShield Pro/);

  var refunded = await start({}, { key: KEYS.REFUNDED, fetch: offline });
  assert.equal(refunded.context.store.get(LICENSE_KEY), KEYS.REFUNDED);
  refunded.vscode.answers.info.push(undefined);
  await h.withFetch(gumroad.createFakeGumroad().fetch, function () {
    return refunded.vscode.run('pasteshield.initTeamPolicy');
  });
  assert.equal(refunded.context.store.get(LICENSE_KEY), '', 'a key Gumroad now rejects is removed');
  assert.match(refunded.vscode.shown.info.pop(), /Team \.pasteshield\.json Policy .* unlocks/);
});

test('copy sanitized selection: needs an editor, copies the selection or the document', async function () {
  var app = await start({ config: { showNotificationSummary: true } }, { globalState: { [COUNT_KEY]: 'not a number', [MILESTONE_KEY]: 'x' } });
  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.match(app.vscode.shown.warning[0], /Open a text editor first/);

  app.vscode.window.activeTextEditor = fv.createEditor('plain text\n' + SECRET_TEXT, [0, 5]);
  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(app.vscode.clipboard.text, 'plain');
  assert.match(app.vscode.shown.info.pop(), /Copied selection \(no secrets detected\)/);

  app.vscode.window.activeTextEditor = fv.createEditor(SECRET_TEXT);
  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.match(app.vscode.clipboard.text, /<OPENAI_KEY_1>/);
  assert.match(app.vscode.shown.info.pop(), /Copied sanitized document \(1 secret\(s\) -> <OPENAI_KEY_1>\)\. Safe to paste/);
  assert.equal(app.context.store.get(COUNT_KEY), 1);
  assert.match(app.vscode.window.statusBar.text, /\(1\)$/);
  assert.match(app.vscode.window.statusBar.tooltip, /Cumulative Secrets Protected Locally: 1/);

  app.vscode.window.activeTextEditor = fv.createEditor(FIVE_SECRETS);
  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.match(app.vscode.shown.info.pop(), /secret\(s\) -> (<[A-Z_]+_\d+>, ){3}<[A-Z_]+_\d+>…\)/);
});

test('copy sanitized selection: notifications can be turned off', async function () {
  var app = await start({ config: { showNotificationSummary: false, customPatterns: null }, editor: fv.createEditor(SECRET_TEXT) });
  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.match(app.vscode.clipboard.text, /<OPENAI_KEY_1>/);
  assert.deepEqual(app.vscode.shown.info, []);
});

test('copy sanitized selection: Free users with custom rules get the built-in redactions and a Pro offer', async function () {
  var config = { customPatterns: [{ name: 'CORP_TICKET', pattern: 'SEC-[0-9]{4}' }], companyDomains: null };
  var app = await start({ config: config, editor: fv.createEditor(SECRET_TEXT + 'SEC-1234\n') });
  app.vscode.answers.info.push('Activate Pro ($9)', 'Get Pro ($9) / Team ($29)');
  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.match(app.vscode.shown.info[0], /1 built-in redaction\(s\)\. \(1 custom rule\(s\) in settings require PasteShield Pro\.\)/);
  assert.match(app.vscode.shown.info[1], /Custom Regex & Company Domain Rules unlocks with PasteShield Pro/);
  assert.match(app.vscode.shown.external[0], /utm_content=pro_gate_rules$/);

  app.vscode.shown.info.length = 0;
  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(app.vscode.shown.info.length, 1);
});

test('the Pro offer: activate a key, buy Pro, buy All-Access, or dismiss', async function () {
  var app = await start({ config: { customPatterns: ['SEC-[0-9]{4}'] } });
  app.vscode.answers.info.push('Activate License Key');
  app.vscode.answers.input.push(undefined);
  await app.vscode.run('pasteshield.initTeamPolicy');
  assert.equal(app.vscode.shown.inputs.length, 1);

  app.vscode.answers.info.push('All-Access Pass ($19)');
  await app.vscode.run('pasteshield.exportContextPack');
  assert.match(app.vscode.shown.external.pop(), /craftleaf-all-access\?.*utm_content=pro_gate_pack$/);

  app.vscode.answers.info.push(undefined);
  await app.vscode.run('pasteshield.initTeamPolicy');
  assert.deepEqual(app.vscode.shown.external, []);
  assert.match(app.vscode.shown.info.pop(), /Team \.pasteshield\.json Policy .* unlocks/);
});

test('value milestones: a one-time Pro offer at 10 and 50 protected secrets, never for Pro users', async function () {
  var editor = fv.createEditor(SECRET_TEXT);
  var app = await start({ editor: editor }, { globalState: Object.assign({ [COUNT_KEY]: 9 }, RATED) });
  app.vscode.answers.info.push('Get Pro Key ($9)');
  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.match(app.vscode.shown.info[0], /has protected 10 secrets locally/);
  assert.match(app.vscode.shown.external[0], /utm_content=milestone_10$/);
  assert.equal(app.context.store.get(MILESTONE_KEY), 10);
  assert.equal(app.vscode.shown.info.length, 1);

  app.context.store.set(COUNT_KEY, 49);
  app.vscode.answers.info.push('Activate License Key');
  app.vscode.answers.input.push(undefined);
  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.match(app.vscode.shown.info[1], /has protected 50 secrets/);
  assert.equal(app.vscode.shown.inputs.length, 1);

  app.context.store.set(MILESTONE_KEY, 0);
  app.vscode.answers.info.push("Don't Remind Me");
  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(app.context.store.get(MILESTONE_KEY), 999999);

  app.context.store.set(MILESTONE_KEY, 0);
  app.vscode.answers.info.push(undefined);
  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(app.context.store.get(MILESTONE_KEY), 50);

  var pro = await start({ editor: fv.createEditor(SECRET_TEXT) }, { key: KEYS.PRO, globalState: { [COUNT_KEY]: 9 } });
  await pro.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(pro.context.store.get(COUNT_KEY), 10);
  assert.match(pro.vscode.shown.info[0], /Copied sanitized document/);
});

test('sanitize current editor: needs an editor, reports clean text, redacts in place', async function () {
  var app = await start();
  await app.vscode.run('pasteshield.sanitizeCurrentEditor');
  assert.match(app.vscode.shown.warning[0], /No active editor/);

  app.vscode.window.activeTextEditor = fv.createEditor('nothing here', [0, 7]);
  await app.vscode.run('pasteshield.sanitizeCurrentEditor');
  assert.match(app.vscode.shown.info.pop(), /No secrets detected in current selection\./);

  app.vscode.window.activeTextEditor = fv.createEditor('nothing here');
  await app.vscode.run('pasteshield.sanitizeCurrentEditor');
  assert.match(app.vscode.shown.info.pop(), /No secrets detected in current editor\./);

  var editor = fv.createEditor('x ' + SECRET_TEXT);
  app.vscode.window.activeTextEditor = editor;
  app.vscode.answers.warning.push(undefined);
  await app.vscode.run('pasteshield.sanitizeCurrentEditor');
  assert.match(app.vscode.shown.warning.pop(), /Replace 1 secret\(s\) in the whole file/, '#8: a whole-file rewrite asks first');
  assert.equal(editor.document.text, 'x ' + SECRET_TEXT, 'dismissing the confirmation leaves the file alone');
  app.vscode.answers.warning.push('Replace');
  await app.vscode.run('pasteshield.sanitizeCurrentEditor');
  assert.equal(editor.document.text, 'x key = "<OPENAI_KEY_1>"\n');
  assert.match(app.vscode.shown.info.pop(), /Redacted 1 secret\(s\) in-place/);

  var selected = fv.createEditor('a ' + F.AWS_ACCESS_KEY + ' b', [2, 2 + F.AWS_ACCESS_KEY.length]);
  app.vscode.window.activeTextEditor = selected;
  var warningsBefore = app.vscode.shown.warning.length;
  await app.vscode.run('pasteshield.sanitizeCurrentEditor');
  assert.equal(selected.document.text, 'a <AWS_ACCESS_KEY_1> b');
  assert.equal(app.vscode.shown.warning.length, warningsBefore, 'a selection is rewritten without asking');
});

test('no default keybinding takes over a VS Code built-in chord such as Save All (#8)', function () {
  var manifest = JSON.parse(fs.readFileSync(path.join(h.ROOT, 'vscode-extension', 'package.json'), 'utf8'));
  var builtIns = ['cmd+shift+alt+c', 'ctrl+shift+alt+c', 'cmd+s', 'cmd+alt+s', 'cmd+shift+s', 'cmd+k s', 'ctrl+s', 'ctrl+shift+s', 'ctrl+k s', 'cmd+c', 'cmd+v', 'ctrl+c', 'ctrl+v'];
  manifest.contributes.keybindings.forEach(function (kb) {
    assert.ok(builtIns.indexOf(kb.key) === -1 && builtIns.indexOf(kb.mac) === -1, kb.command + ' uses a built-in chord');
  });
  assert.equal(manifest.contributes.keybindings.some(function (kb) { return kb.command === 'pasteshield.sanitizeCurrentEditor'; }), false);
  var clipboardKb = manifest.contributes.keybindings.filter(function (kb) { return kb.command === 'pasteshield.sanitizeClipboard'; })[0];
  assert.equal(clipboardKb.when, undefined, 'sanitize clipboard must work with no editor focused (#17)');
});

test('store listing uses the words people search for, within Marketplace limits (#11)', function () {
  var manifest = JSON.parse(fs.readFileSync(path.join(h.ROOT, 'vscode-extension', 'package.json'), 'utf8'));
  var allowed = ['AI', 'Chat', 'Programming Languages', 'Snippets', 'Linters', 'Themes', 'Debuggers', 'Formatters', 'Keymaps',
    'SCM Providers', 'Other', 'Extension Packs', 'Language Packs', 'Data Science', 'Machine Learning', 'Visualization',
    'Notebooks', 'Education', 'Testing'];
  assert.deepEqual(manifest.categories, ['AI', 'Chat', 'Linters']);
  manifest.categories.forEach(function (c) { assert.ok(allowed.indexOf(c) !== -1, c + ' is not a Marketplace category'); });
  assert.ok(manifest.contributes.chatParticipants.length > 0, 'the Chat category needs the @pasteshield participant');
  var kw = manifest.keywords;
  // vsce adds its own tags (keybindings, chat-participant); keep the packed total within the Marketplace's 30.
  assert.ok(kw.length <= 28, 'at most 28 keywords');
  assert.equal(new Set(kw).size, kw.length, 'duplicate keyword');
  kw.forEach(function (k) { assert.equal(k, k.toLowerCase(), k); });
  ['secrets', 'api key', '.env', 'leak', 'secret scanner'].forEach(function (k) { assert.ok(kw.indexOf(k) !== -1, k); });
  ['quell', 'pasteguard', 'gitleaks', 'trufflehog'].forEach(function (k) { assert.equal(kw.indexOf(k), -1, 'no competitor names: ' + k); });
  assert.match(manifest.description, /^Redact API keys/);
  assert.match(manifest.description, /\.env secrets/);
  assert.match(manifest.description, /restore the real values/);
  // #135: the 'pii' and 'data loss prevention' searches find the editor listing too
  ['pii', 'personal data', 'dlp', 'data loss prevention'].forEach(function (k) { assert.ok(kw.indexOf(k) !== -1, k); });
  assert.match(manifest.description, /\bPII \(emails, card numbers, IBANs\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'vscode-extension', 'README.md'), 'utf8').split('\n')[2], /\bPII\b/);
});

test('display name keeps the brand first and carries the searched words; store page and changelog quote it (#126)', function () {
  var manifest = JSON.parse(fs.readFileSync(path.join(h.ROOT, 'vscode-extension', 'package.json'), 'utf8'));
  var name = manifest.displayName;
  assert.match(name, /^PasteShield — /);
  assert.ok(name.length <= 60, 'display name over 60 characters: ' + name.length);
  ['redact', 'api key', 'secrets', '.env'].forEach(function (w) { assert.ok(name.toLowerCase().indexOf(w) !== -1, w); });
  var readme = fs.readFileSync(path.join(h.ROOT, 'vscode-extension', 'README.md'), 'utf8');
  assert.equal(readme.split('\n')[0], '# ' + name);
  assert.ok(fs.readFileSync(path.join(h.ROOT, 'vscode-extension', 'CHANGELOG.md'), 'utf8').indexOf('**' + name + '**') !== -1);
});

test('store listing images are PNG/GIF/JPG files in this repository, linked by https or a relative path (#37)', function () {
  var readme = fs.readFileSync(path.join(h.ROOT, 'vscode-extension', 'README.md'), 'utf8');
  var raw = 'https://raw.githubusercontent.com/963239327/pasteshield-secret-sanitizer/main/';
  var images = Array.from(readme.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)|<img[^>]*src="([^"]+)"/g), function (m) { return m[1] || m[2]; });
  assert.ok(images.length > 0, 'the listing needs a picture of the product working');
  images.forEach(function (src) {
    assert.match(src, /\.(png|gif|jpe?g)$/i, src + ': vsce rejects SVG');
    assert.ok(!/^http:/.test(src), src + ': https only');
    if (/^https:/.test(src)) {
      assert.ok(src.indexOf(raw) === 0, src + ': host listing images in this repository at main');
      assert.ok(fs.existsSync(path.join(h.ROOT, src.slice(raw.length))), src + ' is missing');
    } else {
      assert.ok(fs.existsSync(path.join(h.ROOT, 'vscode-extension', src)), src + ' is missing');
    }
  });
});

test('sanitize clipboard: works without an editor, and restore brings the original back (#17)', async function () {
  var app = await start({ config: { showNotificationSummary: true } }, { globalState: { 'pasteshield.browserOffer': 0 } });
  await app.vscode.run('pasteshield.sanitizeClipboard');
  assert.match(app.vscode.shown.warning.pop(), /clipboard has no text/);

  var original = 'OPENAI_API_KEY=' + F.OPENAI_KEY + '\nDEBUG=true\ncurl -H "Authorization: token ' + F.GITHUB_PAT + '" https://api.github.com\n';
  app.vscode.clipboard.text = original;
  await app.vscode.run('pasteshield.sanitizeClipboard');
  var sanitized = app.vscode.clipboard.text;
  assert.equal(sanitized.indexOf(F.OPENAI_KEY), -1);
  assert.equal(sanitized.indexOf(F.GITHUB_PAT), -1);
  assert.match(sanitized, /DEBUG=true/);
  assert.match(app.vscode.shown.info.pop(), /^PasteShield: Sanitized the clipboard \(2 secret\(s\) -> <[A-Z_]+_1>, <[A-Z_]+_1>\)\. Safe to paste/);
  assert.match(app.vscode.window.statusBar.text, /\(2\)$/);

  await app.vscode.run('pasteshield.restoreFromClipboard');
  assert.equal(app.vscode.clipboard.text, original);

  app.vscode.clipboard.text = 'nothing secret here';
  await app.vscode.run('pasteshield.sanitizeClipboard');
  assert.equal(app.vscode.clipboard.text, 'nothing secret here');
  assert.match(app.vscode.shown.info.pop(), /^PasteShield: Checked the clipboard \(no secrets detected\)\.$/);
});

test('paste sanitized: offered where the paste API exists, only for text with secrets (#17)', async function () {
  var app = await start({ pasteApi: true });
  assert.equal(app.context.subscriptions.length, 22);
  var reg = app.vscode.pasteProviders[0];
  assert.deepEqual(reg.metadata.pasteMimeTypes, ['text/plain']);
  assert.equal(reg.metadata.providedPasteEditKinds[0].value, 'text.pasteshield.sanitized');
  function transfer(text) {
    return { get: function (mime) { return mime === 'text/plain' && text !== null ? { asString: async function () { return text; } } : undefined; } };
  }
  assert.equal(await reg.provider.provideDocumentPasteEdits({}, [], transfer(null)), undefined);
  assert.equal(await reg.provider.provideDocumentPasteEdits({}, [], transfer('plain words')), undefined);

  var edits = await reg.provider.provideDocumentPasteEdits({}, [], transfer(SECRET_TEXT));
  assert.equal(edits.length, 1);
  assert.equal(edits[0].insertText, 'key = "<OPENAI_KEY_1>"\n');
  assert.equal(edits[0].title, 'Paste sanitized (PasteShield: 1 secret(s) redacted)');
  assert.match(app.vscode.window.statusBar.text, /\(1\)$/);
  app.vscode.clipboard.text = edits[0].insertText;
  await app.vscode.run('pasteshield.restoreFromClipboard');
  assert.equal(app.vscode.clipboard.text, SECRET_TEXT);
});

test('sanitize current editor: quiet when notifications are off or a milestone was shown', async function () {
  var app = await start({ config: { showNotificationSummary: false }, editor: fv.createEditor(SECRET_TEXT) });
  app.vscode.answers.warning.push('Replace');
  await app.vscode.run('pasteshield.sanitizeCurrentEditor');
  assert.deepEqual(app.vscode.shown.info, []);

  var milestone = await start({ editor: fv.createEditor(SECRET_TEXT) }, { globalState: Object.assign({ [COUNT_KEY]: 9 }, RATED) });
  milestone.vscode.answers.warning.push('Replace');
  await milestone.vscode.run('pasteshield.sanitizeCurrentEditor');
  assert.equal(milestone.vscode.shown.info.length, 1);
  assert.match(milestone.vscode.shown.info[0], /has protected 10 secrets/);
});

test('restore: an empty vault only warns', async function () {
  var app = await start();
  await app.vscode.run('pasteshield.restorePlaceholders');
  assert.match(app.vscode.shown.warning[0], /Session vault is currently empty/);
});

test('restore: a selection with known placeholders is restored in place', async function () {
  var app = await start();
  var token = await vaultSecret(app);
  var text = 'a ' + token + ' b';
  var editor = fv.createEditor(text, [0, text.length]);
  app.vscode.window.activeTextEditor = editor;
  await app.vscode.run('pasteshield.restorePlaceholders');
  assert.equal(editor.document.text, 'a ' + F.OPENAI_KEY + ' b');
  assert.match(app.vscode.shown.info.pop(), /Restored 1 placeholder\(s\) in selection/);
});

test('restore: falls back from the selection to the document, then to the clipboard', async function () {
  var app = await start(undefined, { globalState: NO_OFFER });
  var token = await vaultSecret(app);

  // a selection with an unknown placeholder and a document with the known one
  var doc = '<UNKNOWN_9> then ' + token;
  var editor = fv.createEditor(doc, [0, 11]);
  app.vscode.window.activeTextEditor = editor;
  app.vscode.clipboard.text = '';
  await app.vscode.run('pasteshield.restorePlaceholders');
  assert.equal(editor.document.text, '<UNKNOWN_9> then ' + F.OPENAI_KEY);
  assert.match(app.vscode.shown.info.pop(), /in active editor/);

  // a selection without placeholders, a document with only unknown ones, a clipboard with the known one
  app.vscode.window.activeTextEditor = fv.createEditor('plain <UNKNOWN_9>', [0, 5]);
  app.vscode.clipboard.text = 'reply ' + token;
  await app.vscode.run('pasteshield.restorePlaceholders');
  assert.equal(app.vscode.clipboard.text, 'reply ' + F.OPENAI_KEY);
  assert.match(app.vscode.shown.info.pop(), /inside your clipboard/);

  // no editor, a clipboard with only unknown placeholders
  app.vscode.window.activeTextEditor = undefined;
  app.vscode.clipboard.text = 'reply <UNKNOWN_9>';
  await app.vscode.run('pasteshield.restorePlaceholders');
  assert.match(app.vscode.shown.info.pop(), /No matching session vault placeholders/);

  // an editor without placeholders and an empty clipboard
  app.vscode.window.activeTextEditor = fv.createEditor('plain');
  app.vscode.clipboard.text = '';
  await app.vscode.run('pasteshield.restorePlaceholders');
  assert.match(app.vscode.shown.info.pop(), /No matching session vault placeholders/);
});

test('restore from clipboard: restores the clipboard first and offers to paste it', async function () {
  var app = await start(undefined, { globalState: NO_OFFER });
  var token = await vaultSecret(app);
  var editor = fv.createEditor('[]', [1, 1]);
  app.vscode.window.activeTextEditor = editor;

  app.vscode.clipboard.text = 'use ' + token;
  app.vscode.answers.info.push('Paste at Cursor');
  await app.vscode.run('pasteshield.restoreFromClipboard');
  assert.equal(app.vscode.clipboard.text, 'use ' + F.OPENAI_KEY);
  assert.equal(editor.document.text, '[use ' + F.OPENAI_KEY + ']');

  app.vscode.clipboard.text = 'use ' + token;
  app.vscode.answers.info.push('Paste at Cursor');
  app.vscode.window.activeTextEditor = editor;
  var before = editor.document.text;
  app.vscode.answers.info[0] = function () {
    app.vscode.window.activeTextEditor = undefined;
    return 'Paste at Cursor';
  };
  await app.vscode.run('pasteshield.restoreFromClipboard');
  assert.equal(editor.document.text, before);

  app.vscode.window.activeTextEditor = editor;
  app.vscode.clipboard.text = 'use ' + token;
  app.vscode.answers.info.push(undefined);
  await app.vscode.run('pasteshield.restoreFromClipboard');
  assert.equal(editor.document.text, before);

  app.vscode.window.activeTextEditor = undefined;
  app.vscode.clipboard.text = 'use ' + token;
  var shownBefore = app.vscode.shown.info.length;
  await app.vscode.run('pasteshield.restoreFromClipboard');
  assert.equal(app.vscode.clipboard.text, 'use ' + F.OPENAI_KEY);
  assert.equal(app.vscode.shown.info.length, shownBefore);

  app.vscode.clipboard.text = 'use <UNKNOWN_3>';
  await app.vscode.run('pasteshield.restoreFromClipboard');
  assert.match(app.vscode.shown.info.pop(), /No matching session vault placeholders/);
});

var RESTORES_KEY = 'pasteshield.successfulRestores';
/** Answers `pick` to the rating ask and nothing to the other notes of the next `n` dialogs. */
function answerRating(app, pick, n) {
  for (var i = 0; i < (n || 3); i++) {
    app.vscode.answers.info.push(function (msg) { return /A rating helps/.test(msg) ? pick : undefined; });
  }
}

async function restoreClipboard(app, token) {
  app.vscode.window.activeTextEditor = undefined;
  app.vscode.clipboard.text = 'reply ' + token;
  await app.vscode.run('pasteshield.restorePlaceholders');
}

function ratingAsks(app) {
  return app.vscode.shown.info.filter(function (m) { return /A rating helps/.test(m); });
}

test('rating ask: once at the 3rd restore; Later asks once more after 20 more restores', async function () {
  var app = await start(undefined, { globalState: NO_OFFER });
  var token = await vaultSecret(app);
  await restoreClipboard(app, token);
  await restoreClipboard(app, '<UNKNOWN_9>');
  await restoreClipboard(app, token);
  assert.equal(app.context.store.get(RESTORES_KEY), 2);
  assert.deepEqual(ratingAsks(app), []);

  answerRating(app, 'Later');
  await restoreClipboard(app, token);
  assert.deepEqual(ratingAsks(app), ['PasteShield has protected 1 secrets for you. A rating helps other developers find it.']);
  assert.equal(app.context.store.get(RATING_KEY), 23);
  assert.deepEqual(app.vscode.shown.external, []);

  for (var i = 4; i < 23; i++) await restoreClipboard(app, token);
  assert.equal(ratingAsks(app).length, 1);
  answerRating(app, 'Later');
  await restoreClipboard(app, token);
  assert.equal(ratingAsks(app).length, 2);
  assert.equal(app.context.store.get(RATING_KEY), 0);
  await restoreClipboard(app, token);
  assert.equal(ratingAsks(app).length, 2);
});

test('rating ask: Never ends it; closing the note counts as Later; the setting turns it off', async function () {
  var never = await start(undefined, { globalState: Object.assign({ [RESTORES_KEY]: 2 }, NO_OFFER) });
  var token = await vaultSecret(never);
  answerRating(never, 'Never');
  await restoreClipboard(never, token);
  assert.equal(never.context.store.get(RATING_KEY), 0);
  await restoreClipboard(never, token);
  assert.equal(ratingAsks(never).length, 1);

  var closed = await start(undefined, { globalState: Object.assign({ [RESTORES_KEY]: 9 }, NO_OFFER) });
  await restoreClipboard(closed, await vaultSecret(closed));
  assert.equal(closed.context.store.get(RATING_KEY), 30);

  var off = await start({ config: { ratingPrompt: false } }, { globalState: Object.assign({ [RESTORES_KEY]: 2 }, NO_OFFER) });
  await restoreClipboard(off, await vaultSecret(off));
  assert.deepEqual(ratingAsks(off), []);
  assert.equal(off.context.store.get(RATING_KEY), undefined);
});

test('rating ask: Rate opens the store the host installs from', async function () {
  var cases = [
    ['vscode', 'https://marketplace.visualstudio.com/items?itemName=craftleaf-studio.pasteshield-ai-secret-sanitizer&ssr=false#review-details'],
    ['vscode-insiders', 'https://marketplace.visualstudio.com/items?itemName=craftleaf-studio.pasteshield-ai-secret-sanitizer&ssr=false#review-details'],
    ['cursor', 'https://open-vsx.org/extension/craftleaf-studio/pasteshield-ai-secret-sanitizer/reviews'],
    [undefined, 'https://open-vsx.org/extension/craftleaf-studio/pasteshield-ai-secret-sanitizer/reviews']
  ];
  for (var c of cases) {
    var app = await start({ uriScheme: c[0] }, { globalState: Object.assign({ [RESTORES_KEY]: 2 }, NO_OFFER) });
    var token = await vaultSecret(app);
    answerRating(app, 'Rate');
    await restoreClipboard(app, token);
    assert.deepEqual(app.vscode.shown.external, [c[1]], String(c[0]));
    assert.equal(app.context.store.get(RATING_KEY), 0);
  }
});

test('rating ask: skipped in a session that showed the Pro milestone; paste & unmask counts', async function () {
  var app = await start(undefined, { globalState: Object.assign({ [RESTORES_KEY]: 2, [COUNT_KEY]: 9, [RATING_KEY]: 3 }, NO_OFFER) });
  var token = await vaultSecret(app);
  assert.equal(app.context.store.get(MILESTONE_KEY), 10);
  await restoreClipboard(app, token);
  assert.equal(app.context.store.get(RESTORES_KEY), 3);
  assert.deepEqual(ratingAsks(app), []);

  var paste = await start(undefined, { globalState: Object.assign({ [RESTORES_KEY]: 2 }, NO_OFFER) });
  var pasteToken = await vaultSecret(paste);
  paste.vscode.window.activeTextEditor = fv.createEditor('', [0, 0]);
  paste.vscode.clipboard.text = 'reply ' + pasteToken;
  answerRating(paste, 'Never');
  await paste.vscode.run('pasteshield.pasteAndRestoreClipboard');
  assert.equal(ratingAsks(paste).length, 1);
  assert.equal(paste.context.store.get(RATING_KEY), 0);
});

/** A session that started on an earlier day with `count` protected secrets. */
function dayTwo(count, extra) {
  return start(extra && extra.setup, { globalState: Object.assign({ [COUNT_KEY]: count, [FIRST_SEEN_KEY]: '2000-1-1' }, NO_OFFER, extra && extra.state) });
}

/** Masks one secret with Copy Sanitized, keeping the notes it showed. */
async function maskOne(app) {
  app.vscode.window.activeTextEditor = fv.createEditor(SECRET_TEXT);
  await app.vscode.run('pasteshield.copySanitizedSelection');
}

test('rating ask (#121): masking users are asked at 5 protected secrets, not on the install day, before any Pro offer', async function () {
  var installDay = await start(undefined, { globalState: Object.assign({ [COUNT_KEY]: 9 }, NO_OFFER) });
  var firstSeen = installDay.context.store.get(FIRST_SEEN_KEY);
  assert.match(firstSeen, /^\d{4}-\d{1,2}-\d{1,2}$/);
  await maskOne(installDay);
  assert.deepEqual(ratingAsks(installDay), []);
  assert.equal(installDay.context.store.get(MILESTONE_KEY), undefined);
  assert.match(installDay.vscode.shown.info[0], /Copied sanitized document/);
  var again = await start(undefined, { globalState: { [FIRST_SEEN_KEY]: '2000-1-1' } });
  assert.equal(again.context.store.get(FIRST_SEEN_KEY), '2000-1-1');

  var below = await dayTwo(3);
  await maskOne(below);
  assert.deepEqual(ratingAsks(below), []);

  var app = await dayTwo(9);
  answerRating(app, 'Later');
  await maskOne(app);
  assert.deepEqual(ratingAsks(app), ['PasteShield has protected 10 secrets for you. A rating helps other developers find it.']);
  assert.equal(app.context.store.get(MILESTONE_KEY), undefined);
  assert.equal(app.context.store.get(RATING_KEY), 20);
  assert.equal(app.context.store.get(RATING_MASK_KEY), 30);
  assert.equal(app.vscode.shown.info.length, 1);

  var next = await start(undefined, { globalState: Object.fromEntries(app.context.store) });
  await maskOne(next);
  assert.equal(next.context.store.get(MILESTONE_KEY), 10);
  assert.deepEqual(ratingAsks(next), []);

  var reask = await dayTwo(29, { state: { [RATING_KEY]: 20, [RATING_MASK_KEY]: 30, [MILESTONE_KEY]: 10 } });
  answerRating(reask, 'Later');
  await maskOne(reask);
  assert.equal(ratingAsks(reask).length, 1);
  assert.equal(reask.context.store.get(RATING_KEY), 0);
  assert.equal(reask.context.store.get(RATING_MASK_KEY), 0);
  await maskOne(reask);
  assert.equal(ratingAsks(reask).length, 1);
});

test('rating ask (#121): Rate from masking opens the store; the setting off or an earlier Later leaves only the Pro offer', async function () {
  var rate = await dayTwo(4, { setup: { uriScheme: 'vscode' } });
  answerRating(rate, 'Rate');
  await maskOne(rate);
  assert.match(rate.vscode.shown.external[0], /marketplace\.visualstudio\.com.*#review-details$/);
  assert.equal(rate.context.store.get(RATING_MASK_KEY), 0);

  var off = await dayTwo(9, { setup: { config: { ratingPrompt: false } } });
  await maskOne(off);
  assert.deepEqual(ratingAsks(off), []);
  assert.equal(off.context.store.get(MILESTONE_KEY), 10);

  var laterBefore = await dayTwo(29, { state: { [RATING_KEY]: 23 } });
  await maskOne(laterBefore);
  assert.deepEqual(ratingAsks(laterBefore), []);
  assert.equal(laterBefore.context.store.get(MILESTONE_KEY), 10);
});

var BROWSER_KEY = 'pasteshield.browserOffer';
var CHROME = 'https://chromewebstore.google.com/detail/ijnbemfmajeojenchanlfcjkgoaidnde';
var EDGE = 'https://microsoftedge.microsoft.com/addons/detail/ffeejigoapcghpmgmenjmkgomhljignc';
var FIREFOX = 'https://addons.mozilla.org/en-US/firefox/addon/pasteshield/';
var XSELL = '?utm_source=pasteshield&utm_medium=vscode&utm_campaign=browser-xsell&utm_content=';

function browserOffers(app) {
  return app.vscode.shown.info.filter(function (m) { return /in your browser\.$/.test(m); });
}

async function sanitizeClipboard(app, text) {
  app.vscode.clipboard.text = text;
  await app.vscode.run('pasteshield.sanitizeClipboard');
}

test('browser offer (#88): once after a clipboard sanitize that masked something; Get it opens the store', async function () {
  var app = await start(undefined, { globalState: NO_OFFER });
  app.vscode.answers.info.push(undefined);
  await sanitizeClipboard(app, 'nothing secret here');
  assert.deepEqual(browserOffers(app), []);
  app.vscode.answers.info.push(undefined, 'Get it for Edge');
  await sanitizeClipboard(app, SECRET_TEXT);
  assert.deepEqual(browserOffers(app), ['PasteShield can do this automatically when you paste into ChatGPT, Claude, Gemini and other AI chats in your browser.']);
  assert.deepEqual(app.vscode.shown.external, [EDGE + XSELL + 'notice']);
  assert.equal(app.context.store.get(BROWSER_KEY), 0);
  await sanitizeClipboard(app, SECRET_TEXT);
  assert.equal(browserOffers(app).length, 1);
});

test('browser offer (#88): Not now asks once more after 10 more sanitizes; Don\'t show again ends it', async function () {
  var app = await start(undefined, { globalState: NO_OFFER });
  await sanitizeClipboard(app, SECRET_TEXT);
  assert.equal(app.context.store.get(BROWSER_KEY), 11);
  var fresh = await start(undefined, { globalState: Object.assign({ [BROWSER_KEY]: 11, [BROWSER_KEY + 'Uses']: 9 }, NO_OFFER) });
  await sanitizeClipboard(fresh, SECRET_TEXT);
  assert.deepEqual(browserOffers(fresh), []);
  fresh.vscode.answers.info.push(undefined, 'Not now');
  await sanitizeClipboard(fresh, SECRET_TEXT);
  assert.equal(browserOffers(fresh).length, 1);
  assert.equal(fresh.context.store.get(BROWSER_KEY), 0);

  var never = await start(undefined, { globalState: NO_OFFER });
  never.vscode.answers.info.push(undefined, "Don't show again");
  await sanitizeClipboard(never, SECRET_TEXT);
  assert.equal(never.context.store.get(BROWSER_KEY), 0);
  assert.deepEqual(never.vscode.shown.external, []);
});

test('browser offer (#88): never in a session that showed the Pro milestone or the rating ask, and vice versa', async function () {
  var milestone = await start(undefined, { globalState: Object.assign({ [COUNT_KEY]: 9 }, RATED, NO_OFFER) });
  await sanitizeClipboard(milestone, SECRET_TEXT);
  assert.equal(milestone.context.store.get(MILESTONE_KEY), 10);
  assert.deepEqual(browserOffers(milestone), []);
  assert.equal(milestone.context.store.get(BROWSER_KEY), undefined);

  var rated = await start(undefined, { globalState: Object.assign({ [RESTORES_KEY]: 2 }, NO_OFFER) });
  var token = await vaultSecret(rated);
  answerRating(rated, 'Never');
  await restoreClipboard(rated, token);
  assert.equal(ratingAsks(rated).length, 1);
  await sanitizeClipboard(rated, SECRET_TEXT);
  assert.deepEqual(browserOffers(rated), []);

  var offered = await start(undefined, { globalState: Object.assign({ [COUNT_KEY]: 8, [RESTORES_KEY]: 2 }, NO_OFFER) });
  await sanitizeClipboard(offered, SECRET_TEXT);
  assert.equal(browserOffers(offered).length, 1);
  await sanitizeClipboard(offered, FIVE_SECRETS);
  assert.equal(offered.context.store.get(MILESTONE_KEY), undefined);
  var offeredToken = await vaultSecret(offered);
  await restoreClipboard(offered, offeredToken);
  assert.deepEqual(ratingAsks(offered), []);
});

test('get the browser extension (#88): the walkthrough and the palette open the picked store with their own tag', async function () {
  var app = await start();
  app.vscode.answers.pick.push(function (items) { return items[0]; }, undefined);
  await app.vscode.run('pasteshield.getBrowserExtension', 'walkthrough');
  await app.vscode.run('pasteshield.getBrowserExtension');
  assert.deepEqual(app.vscode.shown.picks[0].items.map(function (i) { return i.label; }), ['Chrome', 'Edge', 'Firefox']);
  assert.deepEqual(app.vscode.shown.external, [CHROME + XSELL + 'walkthrough']);
  app.vscode.answers.pick.push(function (items) { return items[1]; });
  await app.vscode.run('pasteshield.getBrowserExtension');
  assert.equal(app.vscode.shown.external[1], EDGE + XSELL + 'command');
  app.vscode.answers.pick.push(function (items) { return items[2]; });
  await app.vscode.run('pasteshield.getBrowserExtension');
  assert.equal(app.vscode.shown.external[2], FIREFOX + XSELL + 'command');
});

test('the editor links the browser listings the READMEs link (#88)', function () {
  var src = fs.readFileSync(path.join(h.ROOT, 'vscode-extension/extension.js'), 'utf8');
  var stores = src.match(/https:\/\/(?:microsoftedge\.microsoft\.com\/addons\/detail|addons\.mozilla\.org\/[\w-]+\/firefox\/addon|chromewebstore\.google\.com\/detail)\/[\w-]+/g);
  ['README.md', 'vscode-extension/README.md'].forEach(function (file) {
    var readme = fs.readFileSync(path.join(h.ROOT, file), 'utf8');
    var line = readme.split('\n').filter(function (l) { return /PasteShield for AI chat pages|Install from the Chrome Web Store/.test(l); }).join('\n');
    var linked = line.match(/https:\/\/(?:microsoftedge\.microsoft\.com\/addons\/detail|addons\.mozilla\.org\/[\w-]+\/firefox\/addon|chromewebstore\.google\.com\/detail)\/[\w-]+/g);
    assert.deepEqual(linked, stores, file);
    // unpublished listings stay unlinked: CleanPrint's Chrome item (2026-12-20, #99)
    assert.equal(readme.includes('hhddimollfaefjikonpjepfbnnoomejb'), false, file);
  });
});

test('paste & auto-unmask: needs an editor and clipboard text, restores known placeholders', async function () {
  var app = await start();
  await app.vscode.run('pasteshield.pasteAndRestoreClipboard');
  assert.match(app.vscode.shown.warning[0], /Focus a text editor first/);

  var editor = fv.createEditor('', [0, 0]);
  app.vscode.window.activeTextEditor = editor;
  app.vscode.clipboard.text = '';
  await app.vscode.run('pasteshield.pasteAndRestoreClipboard');
  assert.equal(editor.document.text, '');

  app.vscode.clipboard.text = 'as is <OPENAI_KEY_1>';
  await app.vscode.run('pasteshield.pasteAndRestoreClipboard');
  assert.equal(editor.document.text, 'as is <OPENAI_KEY_1>');
  assert.deepEqual(app.vscode.shown.info, []);

  var token = await vaultSecret(app);
  var target = fv.createEditor('', [0, 0]);
  app.vscode.window.activeTextEditor = target;
  app.vscode.clipboard.text = 'reply ' + token;
  await app.vscode.run('pasteshield.pasteAndRestoreClipboard');
  assert.equal(target.document.text, 'reply ' + F.OPENAI_KEY);
  assert.match(app.vscode.shown.info.pop(), /auto-unmasked 1 vaulted secret/);

  app.vscode.clipboard.text = 'nothing vaulted';
  await app.vscode.run('pasteshield.pasteAndRestoreClipboard');
  assert.deepEqual(app.vscode.shown.info, []);

  var quiet = await start({ config: { showNotificationSummary: false } });
  var quietToken = await vaultSecret(quiet);
  quiet.vscode.window.activeTextEditor = fv.createEditor('', [0, 0]);
  quiet.vscode.clipboard.text = quietToken;
  await quiet.vscode.run('pasteshield.pasteAndRestoreClipboard');
  assert.deepEqual(quiet.vscode.shown.info, []);
});

test('team policy: Pro writes .pasteshield.json once, without a folder it opens a preview', async function () {
  var free = await start();
  free.vscode.answers.info.push(undefined);
  await free.vscode.run('pasteshield.initTeamPolicy');
  assert.match(free.vscode.shown.info[0], /Team \.pasteshield\.json Policy/);

  var dir = folder('team');
  var pro = await start({ workspaceFolders: [{ uri: uri(dir) }] }, { key: KEYS.PRO });
  await pro.vscode.run('pasteshield.initTeamPolicy');
  var policyFile = path.join(dir, '.pasteshield.json');
  assert.match(fs.readFileSync(policyFile, 'utf8'), /"blockPreCommitOnSecret": true/);
  assert.equal(pro.vscode.shown.documents[0].path, policyFile);
  assert.match(pro.vscode.shown.info[0], /Team Policy initialized! .*\(husky and core\.hooksPath included\)\. Recommended the VS Code extension to teammates: .*team.\.vscode.extensions\.json$/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '.vscode', 'extensions.json'), 'utf8')), { recommendations: ['craftleaf-studio.pasteshield-ai-secret-sanitizer'] });

  fs.writeFileSync(policyFile, '{"teamName":"Mine"}');
  await pro.vscode.run('pasteshield.initTeamPolicy');
  assert.equal(fs.readFileSync(policyFile, 'utf8'), '{"teamName":"Mine"}');
  assert.match(pro.vscode.shown.info[1], /\(husky and core\.hooksPath included\)\.$/, 'already recommended: nothing more to say');

  var noFolder = await start({}, { key: KEYS.PRO });
  await noFolder.vscode.run('pasteshield.initTeamPolicy');
  assert.equal(noFolder.vscode.shown.documents[0].language, 'json');
  assert.match(noFolder.vscode.shown.documents[0].content, /INTERNAL_TICKET_TOKEN/);
});

test('workspace policy: merged into the settings; missing, broken or unreadable policies are ignored', async function () {
  var policy = {
    redactEmails: false,
    redactInternalIps: false,
    companyDomains: ['corp.example', 'dup.example'],
    customPatterns: [{ name: 'CORP_TICKET', pattern: 'SEC-[0-9]{4}' }]
  };
  var dir = folder('policy', { '.pasteshield.json': JSON.stringify(policy) });
  var text = 'mail dev@example-corp.io ip 10.1.2.3 host api.corp.example ticket SEC-1234';
  var app = await start({
    workspaceFolders: [{ uri: uri(dir) }],
    config: { companyDomains: ['dup.example'] },
    editor: fv.createEditor(text)
  }, { key: KEYS.PRO });
  await app.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(app.vscode.clipboard.text, 'mail dev@example-corp.io ip 10.1.2.3 host <COMPANY_DOMAIN_1> ticket <CORP_TICKET_1>');

  var cases = [
    [{ uri: uri(folder('no-policy')) }],
    [{ uri: uri(folder('broken-policy', { '.pasteshield.json': '{ nope' })) }],
    [{ uri: uri(folder('dir-policy', { '.pasteshield.json/x': '' })) }],
    [{ uri: {} }],
    [{ uri: uri(folder('half-policy', { '.pasteshield.json': '{"teamName":"T"}' })) }]
  ];
  for (var i = 0; i < cases.length; i++) {
    var other = await start({ workspaceFolders: cases[i], editor: fv.createEditor('mail dev@example-corp.io') });
    await other.vscode.run('pasteshield.copySanitizedSelection');
    assert.equal(other.vscode.clipboard.text, 'mail <EMAIL_1>', 'case ' + i);
  }
});

test('a broken policy or rule is named once, and again after it was corrected (#207)', async function () {
  var dir = folder('typo-policy', { '.pasteshield.json': '{ nope' });
  var app = await start({ workspaceFolders: [{ uri: uri(dir) }], editor: fv.createEditor('mail dev@example-corp.io') }, { key: KEYS.PRO });
  function named() {
    return app.vscode.shown.warning.filter(function (m) { return m.includes('Rules not applied'); });
  }
  async function copyWith(policy) {
    if (policy) fs.writeFileSync(path.join(dir, '.pasteshield.json'), policy);
    await app.vscode.run('pasteshield.copySanitizedSelection');
  }
  await copyWith();
  await copyWith();
  assert.deepEqual(named(), ['PasteShield: Rules not applied: 1 (.pasteshield.json: not valid JSON). What they should mask is not masked.']);
  await copyWith('{"customPatterns": ["TICKET::("]}');
  assert.match(named()[1], /1 \(TICKET: Unterminated group\)/);
  await copyWith('{}');
  await copyWith('{ nope');
  assert.equal(named().length, 3);
});

test('entropy detection (#24): on by default, off with the setting, and the workspace policy wins', async function () {
  var line = require('./helpers/entropy-corpus').SECRETS[4].line;
  var on = await start({ editor: fv.createEditor(line) });
  await on.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(on.vscode.clipboard.text, 'export MAPBOX=<ENV_SECRET_1>');
  var off = await start({ config: { entropyDetection: false }, editor: fv.createEditor(line) });
  await off.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(off.vscode.clipboard.text, line);
  var dir = folder('entropy-policy', { '.pasteshield.json': '{"entropy": true}' });
  var policy = await start({ workspaceFolders: [{ uri: uri(dir) }], config: { entropyDetection: false }, editor: fv.createEditor(line) });
  await policy.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(policy.vscode.clipboard.text, 'export MAPBOX=<ENV_SECRET_1>');
});

test('personal data (#90): cards masked and phones kept by default; settings and the workspace policy switch them', async function () {
  var text = 'card 4111111111111111 tel +44 20 7946 0958';
  var on = await start({ editor: fv.createEditor(text) });
  await on.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(on.vscode.clipboard.text, 'card <CARD_NUMBER_1> tel +44 20 7946 0958');
  var flipped = await start({ config: { redactPersonalData: false, redactPhones: true }, editor: fv.createEditor(text) });
  await flipped.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(flipped.vscode.clipboard.text, 'card 4111111111111111 tel <PHONE_1>');
  var dir = folder('pii-policy', { '.pasteshield.json': '{"redactPersonalData": true, "redactPhones": false}' });
  var policy = await start({ workspaceFolders: [{ uri: uri(dir) }], config: { redactPersonalData: false, redactPhones: true }, editor: fv.createEditor(text) });
  await policy.vscode.run('pasteshield.copySanitizedSelection');
  assert.equal(policy.vscode.clipboard.text, 'card <CARD_NUMBER_1> tel +44 20 7946 0958');
});

test.describe('@pasteshield chat participant (#25)', function () {
  var FOOTER = '\n\n---\nPasteShield: ';

  test('a host without the chat API activates with every command and no participant', async function () {
    var app = await start({ pasteApi: true });
    assert.equal(app.vscode.chatParticipants, undefined);
    var chat = await start({ pasteApi: true, chatApi: true });
    assert.equal(chat.context.subscriptions.length, app.context.subscriptions.length + 2);
    assert.equal(typeof chat.vscode.chatParticipants['pasteshield.chat'], 'function');
    // The walkthrough's @pasteshield step shows only where the participant exists (#41).
    assert.equal(app.vscode.contexts['pasteshield.chatParticipant'], undefined);
    assert.equal(chat.vscode.contexts['pasteshield.chatParticipant'], true);
  });

  test('the question and attached files reach the model sanitized; the reply streams back restored', async function () {
    var dir = folder('chat-refs', { '.env': 'OPENAI_KEY=' + F.OPENAI_KEY + '\n', 'notes.txt': 'conn ' + F.DB_URI + '\nignored tail' });
    var app = await start({ chatApi: true });
    var handler = app.vscode.chatParticipants['pasteshield.chat'];
    var model = fv.createChatModel(['Your key <OPENAI_K', 'EY_1> is fine; ', 'see <DB_URI_1>', ' or &l', 't;OPENAI_KEY', '_1&g', 't; or %', '3COPENAI_KEY_1%3', 'E or <OPENAI\\', '_KEY\\_1>', ' and 1 < 2 <']);
    var stream = fv.createChatStream();
    var result = await handler({
      prompt: 'why does ' + F.OPENAI_KEY + ' fail? #file:.env',
      references: [
        { id: 'file', value: uri(path.join(dir, '.env')) },
        { id: 'selection', value: { uri: uri(path.join(dir, 'notes.txt')), range: new fv.Range(0, 5 + F.DB_URI.length) } },
        { id: 'text', value: 'also ' + F.DB_URI },
        { id: 'image', value: { mimeType: 'image/png', data: async function () { return new Uint8Array(); } } },
        { id: 'empty', value: undefined }
      ],
      model: model
    }, { history: [] }, stream, { isCancellationRequested: false });
    assert.deepEqual(result, {});
    var sent = JSON.stringify(model.sent);
    assert.ok(sent.indexOf(F.OPENAI_KEY) === -1 && sent.indexOf(F.DB_URI) === -1, sent);
    assert.equal(model.sent[0].length, 1);
    assert.equal(model.sent[0][0].role, 'user');
    assert.equal(model.sent[0][0].content, 'why does <OPENAI_KEY_1> fail? #file:.env\n\n'
      + 'File .env:\n```\nOPENAI_KEY=<OPENAI_KEY_1>\n\n```\n\n'
      + 'File notes.txt:\n```\nconn <DB_URI_1>\n```\n\n'
      + 'Attached text:\n```\nalso <DB_URI_1>\n```');
    assert.equal(stream.text, 'Your key ' + F.OPENAI_KEY + ' is fine; see ' + F.DB_URI + (' or ' + F.OPENAI_KEY).repeat(3) + ' and 1 < 2 <'
      + FOOTER + '4 secret(s) kept out of this request.');
    assert.match(app.vscode.window.statusBar.text, /2/);
    assert.equal(stream.buttons.length, 1);
    var button = stream.buttons[0];
    await app.vscode.commands.executeCommand(button.command, button.arguments[0]);
    assert.equal(app.vscode.clipboard.text, 'Your key <OPENAI_KEY_1> is fine; see <DB_URI_1> or &lt;OPENAI_KEY_1&gt; or %3COPENAI_KEY_1%3E or <OPENAI\\_KEY\\_1> and 1 < 2 <');
    assert.deepEqual(app.vscode.shown.info.slice(-1), ['PasteShield: Copied the reply with placeholders, safe to share.']);
  });

  test('/scan lists what was found, masked, without a model; /fix asks for code; restoreReplies off keeps placeholders', async function () {
    var app = await start({ chatApi: true, config: { 'chat.restoreReplies': false } });
    var handler = app.vscode.chatParticipants['pasteshield.chat'];
    var model = fv.createChatModel(['Use <OPENAI_KEY_1>.']);
    var scan = fv.createChatStream();
    await handler({ command: 'scan', prompt: 'check ' + F.OPENAI_KEY, references: [{ id: 'text', value: 'nothing here' }], model: model }, { history: [] }, scan, {});
    assert.equal(model.sent.length, 0);
    assert.equal(scan.text.indexOf(F.OPENAI_KEY), -1);
    assert.match(scan.text, /^PasteShield checked these locally; nothing was sent to a model\.\n\n- \*\*Your question\*\*: `<OPENAI_KEY_1>` \(`sk-p[^`]*`\)\n- \*\*Attached text\*\*: nothing found$/);
    var fix = fv.createChatStream();
    await handler({ command: 'fix', prompt: 'fix ' + F.OPENAI_KEY, references: [], model: model }, { history: [] }, fix, {});
    assert.equal(model.sent[0][0].content, 'Answer with the corrected code as complete fenced code blocks, ready to apply.\n\nfix <OPENAI_KEY_1>');
    assert.equal(fix.text, 'Use <OPENAI_KEY_1>.' + FOOTER + '1 secret(s) kept out of this request.');
    assert.equal(fix.buttons.length, 0);
  });

  test('hosts before request.model (VS Code 1.90-1.94) pick a Copilot model, and say so when there is none', async function () {
    var model = fv.createChatModel(['ok']);
    var app = await start({ chatApi: true, chatModels: [model] });
    var stream = fv.createChatStream();
    await app.vscode.chatParticipants['pasteshield.chat']({ prompt: 'hi', references: [] }, { history: [] }, stream, {});
    assert.deepEqual(app.vscode.modelSelectors, [{ vendor: 'copilot' }]);
    assert.equal(stream.text, 'ok' + FOOTER + '0 secret(s) kept out of this request.');
    var none = await start({ chatApi: true });
    var empty = fv.createChatStream();
    await none.vscode.chatParticipants['pasteshield.chat']({ prompt: 'hi', references: [] }, { history: [] }, empty, {});
    assert.equal(empty.text, 'PasteShield: no chat model is available. Sign in to GitHub Copilot and try again.');
  });

  test('earlier turns are re-sent with placeholders, even for values no rule would find again', async function () {
    var app = await start({ chatApi: true });
    var handler = app.vscode.chatParticipants['pasteshield.chat'];
    var first = fv.createChatModel(['Got it.']);
    await handler({ prompt: 'passphrase = "violet anchor"', references: [], model: first }, { history: [] }, fv.createChatStream(), {});
    var second = fv.createChatModel(['Rotate <ENV_SECRET_1> now.']);
    var stream = fv.createChatStream();
    await handler({ prompt: 'and now?', references: [], model: second }, {
      history: [
        { prompt: 'passphrase = "violet anchor"', participant: 'pasteshield.chat' },
        { participant: 'pasteshield.chat', response: [
          { value: { value: 'Your passphrase violet anchor is weak.' } },
          { value: { fsPath: '/tmp/x' } },
          { value: { value: FOOTER + '1 secret(s) kept out of this request.' } }
        ] }
      ]
    }, stream, {});
    assert.deepEqual(second.sent[0], [
      { role: 'user', content: 'passphrase = "<ENV_SECRET_1>"' },
      { role: 'assistant', content: 'Your passphrase <ENV_SECRET_1> is weak.' },
      { role: 'user', content: 'and now?' }
    ]);
    assert.equal(stream.text, 'Rotate violet anchor now.' + FOOTER + '0 secret(s) kept out of this request.');
  });
});

test('hover: shows a masked preview for vaulted placeholders only', async function () {
  var app = await start();
  var provider = app.vscode.hoverProviders[0];
  function doc(range) {
    return {
      getWordRangeAtPosition: function () { return range; },
      getText: function () { return range && range.text; }
    };
  }
  assert.equal(provider.provideHover(doc({ text: '<OPENAI_KEY_1>' }), 0), null);

  var token = await vaultSecret(app);
  assert.equal(provider.provideHover(doc(null), 0), null);
  assert.equal(provider.provideHover(doc({ text: '<UNKNOWN_1>' }), 0), null);
  var hover = provider.provideHover(doc({ text: token }), 0);
  assert.match(hover.contents.value, /Token: `<OPENAI_KEY_1>` → Masked Preview: `sk-p/);
  assert.doesNotMatch(hover.contents.value, new RegExp(F.OPENAI_KEY));
  assert.equal(hover.range.text, token);
});

test('activate Pro: cancel, empty, valid, invalid and offline keys', async function () {
  var app = await start();
  app.vscode.answers.input.push(undefined);
  await app.vscode.run('pasteshield.activateProLicense');
  assert.equal(app.vscode.shown.inputs[0].title, 'PasteShield Pro — Lifetime License Activation');

  app.vscode.answers.input.push('   ');
  app.vscode.answers.info.push(undefined);
  await app.vscode.run('pasteshield.activateProLicense');
  assert.match(app.vscode.shown.info.pop(), /PasteShield Pro unlocks with/);

  await h.withFetch(gumroad.createFakeGumroad().fetch, async function () {
    app.vscode.answers.input.push(KEYS.UNKNOWN, undefined);
    app.vscode.answers.error.push('Try Again');
    await app.vscode.run('pasteshield.activateProLicense');
    assert.match(app.vscode.shown.error.pop(), /Invalid or refunded Gumroad license key \(invalid\)/);
    assert.equal(app.vscode.shown.inputs.length, 4);

    app.vscode.answers.input.push(KEYS.REFUNDED);
    app.vscode.answers.error.push('Get Pro Key ($9)');
    await app.vscode.run('pasteshield.activateProLicense');
    assert.match(app.vscode.shown.error.pop(), /\(refunded\)/);
    assert.match(app.vscode.shown.external.pop(), /pasteshield-pro\?utm_source=vscode_ext/);

    app.vscode.answers.input.push(' ' + KEYS.PRO + ' ');
    await app.vscode.run('pasteshield.activateProLicense');
    assert.equal(app.context.store.get(LICENSE_KEY), KEYS.PRO);
    assert.match(app.vscode.shown.info.pop(), /PasteShield Pro unlocked \(SHIELDPRO\)/);
    assert.match(app.vscode.window.statusBar.text, /PasteShield Pro/);

    app.vscode.answers.input.push(undefined);
    await app.vscode.run('pasteshield.activateProLicense');
    assert.match(app.vscode.shown.inputs.pop().title, /\(Pro already active\)$/);
  });

  app.vscode.answers.input.push(KEYS.PRO);
  app.vscode.answers.error.push(undefined);
  await app.vscode.run('pasteshield.activateProLicense');
  assert.match(app.vscode.shown.error.pop(), /Network unreachable/);
});

test('context pack from the Explorer: bundles readable text files and skips the rest', async function () {
  var root = folder('pack-root', {
    'src/app.js': 'const key = "' + F.OPENAI_KEY + '";\n',
    'src/big.txt': 'x'.repeat(256 * 1024 + 1),
    'src/blob.bin': h.BINARY_HEAD
  });
  var outside = folder('pack-outside', { 'notes.md': 'contact ' + F.EMAIL });
  var files = [
    uri(path.join(root, 'src/app.js')),
    uri(path.join(root, 'src/big.txt')),
    uri(path.join(root, 'src/blob.bin')),
    uri(path.join(root, 'src/missing.js')),
    uri(path.join(outside, 'notes.md'))
  ];
  var app = await start({
    workspaceFolders: [{ uri: uri(root) }],
    findFiles: function (pattern) {
      return pattern.base.fsPath === root ? files : [];
    }
  }, { key: KEYS.PRO });
  await app.vscode.run('pasteshield.exportContextPack', uri(root));
  var md = app.vscode.clipboard.text;
  assert.match(md, /src\/app\.js/);
  assert.match(md, /notes\.md/);
  assert.doesNotMatch(md, /File: `src\/(big\.txt|blob\.bin|missing\.js)/);
  assert.match(md, /\*\*Left Out:\*\* 2 \(src\/big\.txt: over 256 KB, src\/missing\.js: cannot be read\)\n/);
  assert.doesNotMatch(md, new RegExp(F.OPENAI_KEY));
  assert.equal(app.vscode.shown.documents[0].language, 'markdown');
  assert.match(app.vscode.shown.info.pop(), /Bundled 2 file\(s\) with 2 cross-referenced.* Left out: 2 \(src\/big\.txt: over 256 KB, src\/missing\.js: cannot be read\)\.$/);

  // nothing found under a clicked file: the file itself; a clicked file equal to the workspace root
  var single = path.join(root, 'src/app.js');
  var rootFile = await start({ workspaceFolders: [{ uri: uri(single) }] }, { key: KEYS.PRO });
  await rootFile.vscode.run('pasteshield.exportContextPack', uri(single));
  assert.match(rootFile.vscode.clipboard.text, /app\.js/);

  var nothing = await start({}, { key: KEYS.PRO });
  await nothing.vscode.run('pasteshield.exportContextPack', uri(path.join(root, 'src/blob.bin')));
  assert.match(nothing.vscode.shown.warning[0], /No eligible text files found to bundle\.$/);
  await nothing.vscode.run('pasteshield.exportContextPack', uri(path.join(root, 'src/big.txt')));
  assert.match(nothing.vscode.shown.warning[1], /No eligible text files found to bundle\. Left out: 1 \(big\.txt: over 256 KB\)\.$/);
});

test('context pack: says when a folder or the file picker holds more files than it takes', async function () {
  var names = Array.from({ length: 201 }, function (_v, i) { return 'f' + (i + 1) + '.txt'; });
  var root = folder('pack-many', Object.fromEntries(names.map(function (n) { return [n, 'text of ' + n]; })));
  var count = 60;
  var app = await start({
    workspaceFolders: [{ uri: uri(root) }],
    findFiles: function (_pattern, _exclude, max) {
      return names.slice(0, Math.min(count, max)).map(function (f) { return uri(path.join(root, f)); });
    }
  }, { key: KEYS.PRO });
  await app.vscode.run('pasteshield.exportContextPack', uri(root));
  assert.match(app.vscode.shown.info.pop(), /Bundled 60 file\(s\).*clipboard!$/);
  assert.doesNotMatch(app.vscode.clipboard.text, /Left Out/);

  count = 201;
  await app.vscode.run('pasteshield.exportContextPack', uri(root));
  assert.match(app.vscode.shown.info.pop(), /Bundled 60 file\(s\).* Left out: 1 \(everything after the first 60 files\)\.$/);

  async function pickerFor(files) {
    count = files;
    app.vscode.answers.pick.push(function (items) { return items[1]; }, []);
    await app.vscode.run('pasteshield.exportContextPack');
    return app.vscode.shown.picks.pop();
  }
  var all = await pickerFor(200);
  assert.equal(all.items.length, 200);
  assert.match(all.options.placeHolder, /sanitize & bundle$/);
  var cut = await pickerFor(201);
  assert.equal(cut.items.length, 200);
  assert.match(cut.options.placeHolder, /only the first 200 files are listed/);
});

test('context pack from the menu: open documents or picked workspace files', async function () {
  var root = folder('pack-menu', {
    'a.env': 'TOKEN=' + F.GITHUB_PAT + '\n',
    'big.txt': 'y'.repeat(256 * 1024 + 1),
    'blob.bin': h.BINARY_HEAD
  });
  function docOf(scheme, fsPath, text, extra) {
    return Object.assign({
      isClosed: false,
      uri: { scheme: scheme, fsPath: fsPath },
      fileName: 'Untitled-1',
      languageId: 'plaintext',
      getText: function () { return text; }
    }, extra);
  }
  var app = await start({
    workspaceFolders: [{ uri: uri(root) }],
    textDocuments: [
      docOf('file', path.join(root, 'a.env'), 'TOKEN=' + F.GITHUB_PAT),
      docOf('untitled', '', 'mail ' + F.EMAIL),
      docOf('file', path.join(root, 'closed.txt'), 'x', { isClosed: true }),
      docOf('git', path.join(root, 'a.env'), 'x'),
      docOf('file', path.join(root, 'empty.txt'), '   ')
    ],
    findFiles: function () {
      return ['a.env', 'big.txt', 'blob.bin', 'gone.txt'].map(function (f) { return uri(path.join(root, f)); });
    }
  }, { key: KEYS.PRO });

  app.vscode.answers.pick.push(undefined);
  await app.vscode.run('pasteshield.exportContextPack');
  assert.equal(app.vscode.shown.documents.length, 0);

  app.vscode.answers.pick.push(function (items) { return items[0]; });
  await app.vscode.run('pasteshield.exportContextPack');
  assert.match(app.vscode.clipboard.text, /a\.env/);
  assert.match(app.vscode.clipboard.text, /Untitled-1/);
  assert.doesNotMatch(app.vscode.clipboard.text, /closed\.txt|empty\.txt/);

  app.vscode.answers.pick.push(function (items) { return items[1]; }, undefined);
  await app.vscode.run('pasteshield.exportContextPack');
  app.vscode.answers.pick.push(function (items) { return items[1]; }, []);
  await app.vscode.run('pasteshield.exportContextPack');
  assert.equal(app.vscode.shown.documents.length, 1);

  app.vscode.answers.pick.push(function (items) { return items[1]; }, function (items) { return items; });
  await app.vscode.run('pasteshield.exportContextPack');
  assert.equal(app.vscode.shown.picks.pop().items.map(function (i) { return i.label; }).join(','), 'a.env,big.txt,blob.bin,gone.txt');
  assert.match(app.vscode.shown.info.pop(), /Bundled 1 file\(s\).* Left out: 2 \(big\.txt: over 256 KB, gone\.txt: cannot be read\)\.$/);
});

test('secret leak scan: needs Pro and a folder; scans the git diff or the workspace files', async function () {
  var noFolder = await start({}, { key: KEYS.PRO });
  await noFolder.vscode.run('pasteshield.scanSecretLeaks');
  assert.match(noFolder.vscode.shown.warning[0], /Open a workspace folder first/);

  var root = folder('scan', {
    '.env': 'DB_PASSWORD=' + 'TestOnlyPass!9' + '\n',
    'big.txt': 'z'.repeat(1024 * 1024 + 1),
    'big.bin': h.BINARY_HEAD.repeat(50000),
    'blob.bin': h.BINARY_HEAD
  });
  var maxSeen = [];
  var app = await start({
    workspaceFolders: [{ uri: uri(root) }],
    config: { auditMaxFiles: 7 },
    findFiles: function (pattern, exclude, max) {
      maxSeen.push(max);
      return ['.env', 'big.txt', 'big.bin', 'blob.bin', 'gone.txt', 'n6', 'n7', 'n8'].map(function (f) { return uri(path.join(root, f)); });
    }
  }, { key: KEYS.PRO });

  app.vscode.answers.pick.push(undefined);
  await app.vscode.run('pasteshield.scanSecretLeaks');
  assert.equal(app.vscode.shown.documents.length, 0);

  app.vscode.answers.pick.push(function (items) { return items[1]; });
  await app.vscode.run('pasteshield.scanSecretLeaks');
  assert.deepEqual(maxSeen, [8]);
  assert.match(app.vscode.shown.documents[0].content, /\.env/);
  assert.match(app.vscode.shown.info.pop(), /Scanned 1 target\(s\), found 1 potential.*Not read: 5 \(everything after the first 7 files \(pasteshield\.auditMaxFiles\), big\.txt: over 1 MB, gone\.txt: cannot be read, n6: cannot be read, n7: cannot be read\)\./);
  assert.match(app.vscode.shown.documents[0].content, /\*\*Not Read:\*\* 5 \(/);

  h.writeTree(root, { '.env': Buffer.from('\ufeffDB_PASSWORD=' + 'TestOnlyPass!9' + '\n', 'utf16le'), 'n6': 'x' });
  app.vscode.answers.pick.push(function (items) { return items[1]; });
  await app.vscode.run('pasteshield.scanSecretLeaks');
  assert.match(app.vscode.shown.info.pop(), /Scanned 2 target\(s\), found 1 potential/, 'a UTF-16 file is read (#220)');
  app.vscode.shown.documents.pop();

  var diff = [
    'diff --git a/.env b/.env',
    '--- a/.env',
    '+++ b/.env',
    '@@ -7,2 +7,3 @@',
    ' unchanged',
    '+API_KEY=' + F.OPENAI_KEY,
    ' unchanged',
    'diff --git weird-header',
    '+DB_PASSWORD=TestOnlyPass!9',
    'diff --git a/removed.txt b/removed.txt',
    '-gone',
    'diff --git a/no-newline b/no-newline'
  ].join('\n');
  var calls = [];
  await h.withReplaced(cp, 'exec', function (cmd, opts, cb) {
    calls.push(cmd);
    if (cmd === GitDiff.diffCommand('HEAD')) cb(new Error('no HEAD yet'), '');
    else cb(null, diff);
  }, async function () {
    app.vscode.answers.pick.push(function (items) { return items[0]; });
    await app.vscode.run('pasteshield.scanSecretLeaks');
  });
  assert.deepEqual(calls, [GitDiff.diffCommand('HEAD'), GitDiff.diffCommand('')]);
  var report = app.vscode.shown.documents.pop().content;
  assert.match(report, /`\.env:8`/);
  assert.match(report, /`git diff:1`/);
  assert.doesNotMatch(report, /removed\.txt|no-newline/);
  assert.match(app.vscode.shown.info.pop(), /Scanned 2 target\(s\), found 2 potential/);

  await h.withReplaced(cp, 'exec', function (cmd, opts, cb) {
    if (cmd === GitDiff.diffCommand('HEAD')) cb(null, 'diff --git a/x b/x\n-only removed\n');
    else throw new Error('not reached');
  }, async function () {
    app.vscode.answers.pick.push(function (items) { return items[0]; });
    await app.vscode.run('pasteshield.scanSecretLeaks');
  });
  assert.match(app.vscode.shown.info.pop(), /No uncommitted added lines/);

  await h.withReplaced(cp, 'exec', function (cmd, opts, cb) {
    cb(new Error('not a git repository'), cmd === GitDiff.diffCommand('HEAD') ? '' : undefined);
  }, async function () {
    app.vscode.answers.pick.push(function (items) { return items[0]; });
    await app.vscode.run('pasteshield.scanSecretLeaks');
  });
  assert.match(app.vscode.shown.warning.pop(), /The git diff was not checked\. Not read: 1 \(git diff: cannot be read\)\./);

  await h.withReplaced(cp, 'exec', function (cmd, opts, cb) {
    cb(null, '   ');
  }, async function () {
    app.vscode.answers.pick.push(function (items) { return items[0]; });
    await app.vscode.run('pasteshield.scanSecretLeaks');
  });
  assert.match(app.vscode.shown.info.pop(), /No uncommitted added lines/);
});

test('clear vault and the status bar menu', async function () {
  var app = await start();
  await vaultSecret(app);
  await app.vscode.run('pasteshield.clearSessionVault');
  assert.match(app.vscode.shown.info.pop(), /Cleared 1 vaulted placeholder/);
  assert.match(app.vscode.window.statusBar.text, /PasteShield$/);

  app.vscode.answers.pick.push(function (items) {
    return items.filter(function (i) { return i.url; })[0];
  });
  await app.vscode.run('pasteshield.showMenu');
  var freeMenu = app.vscode.shown.picks.pop();
  assert.equal(freeMenu.items.length, 13);
  assert.equal(freeMenu.items[7].cmd, 'pasteshield.checkMcpConfigs');
  assert.equal(freeMenu.items[8].cmd, 'pasteshield.protectAgents');
  assert.equal(freeMenu.items[0].cmd, 'pasteshield.sanitizeClipboard');
  assert.match(freeMenu.options.placeHolder, /^PasteShield \(Free\) — 0 secret/);
  assert.match(app.vscode.shown.external.pop(), /utm_campaign=pasteshield_team_v120&utm_content=status_menu$/);

  app.vscode.answers.pick.push(function (items) { return items[items.length - 1]; });
  await app.vscode.run('pasteshield.showMenu');
  assert.match(app.vscode.shown.info.pop(), /Cleared 0 vaulted/);

  app.vscode.answers.pick.push(undefined);
  await app.vscode.run('pasteshield.showMenu');

  var pro = await start({}, { key: KEYS.PRO });
  pro.vscode.answers.pick.push(undefined);
  await pro.vscode.run('pasteshield.showMenu');
  var proMenu = pro.vscode.shown.picks.pop();
  assert.equal(proMenu.items.length, 12);
  assert.match(proMenu.items[10].label, /Manage \/ Change Pro License Key/);
  assert.match(proMenu.options.placeHolder, /^PasteShield \(Pro\)/);
});

test('secret leak scan for Free users: a preview with counts and files, the full report is Pro', async function () {
  var root = folder('scan-free', {
    '.env': 'DB_PASSWORD=' + 'TestOnlyPass!9' + '\nAPI_KEY=' + F.OPENAI_KEY + '\n',
    'a.js': 'const k = "' + F.GITHUB_PAT + '";\n',
    'b.js': 'const k = "' + F.AWS_ACCESS_KEY + '";\n',
    'c.js': 'const k = "' + F.STRIPE_KEY + '";\n',
    'clean.txt': 'nothing here\n'
  });
  var names = ['.env', 'a.js', 'b.js', 'c.js', 'clean.txt'];
  var app = await start({
    workspaceFolders: [{ uri: uri(root) }],
    findFiles: function () { return names.map(function (f) { return uri(path.join(root, f)); }); }
  });
  var workspace = function (items) { return items[1]; };

  app.vscode.answers.pick.push(workspace);
  app.vscode.answers.warning.push('Full Report — Pro ($9)');
  await app.vscode.run('pasteshield.scanSecretLeaks');
  var msg = app.vscode.shown.warning.pop();
  assert.match(msg, /^PasteShield found 5 potential secret\(s\) in 4 of 5 target\(s\): \.env \(OPENAI_KEY, ENV_SECRET\); a\.js \(GITHUB_TOKEN\); b\.js \(AWS_ACCESS_KEY\); \+1 more\. PasteShield Pro opens/);
  assert.doesNotMatch(msg, /TestOnly/);
  assert.match(app.vscode.shown.external.pop(), /pasteshield-pro\?.*utm_content=scan_preview$/);
  assert.equal(app.vscode.shown.documents.length, 0);

  names = ['.env', 'clean.txt'];
  app.vscode.answers.pick.push(workspace);
  app.vscode.answers.warning.push('Activate License Key');
  app.vscode.answers.input.push(undefined);
  await app.vscode.run('pasteshield.scanSecretLeaks');
  assert.match(app.vscode.shown.warning.pop(), /in 1 of 2 target\(s\): \.env \(OPENAI_KEY, ENV_SECRET\)\. PasteShield Pro/);
  assert.equal(app.vscode.shown.inputs.length, 1);

  app.vscode.answers.pick.push(workspace);
  app.vscode.answers.warning.push(undefined);
  await app.vscode.run('pasteshield.scanSecretLeaks');
  assert.deepEqual(app.vscode.shown.external, []);

  names = ['clean.txt', 'gone.txt'];
  app.vscode.answers.pick.push(workspace);
  await app.vscode.run('pasteshield.scanSecretLeaks');
  assert.match(app.vscode.shown.info.pop(), /No secrets found by the built-in detectors in 1 target\(s\)\. PasteShield Pro also checks.*Not read: 1 \(gone\.txt: cannot be read\)/);

  app.vscode.answers.pick.push(function (items) { return items[0]; });
  await h.withReplaced(cp, 'exec', function (cmd, opts, cb) {
    cb(null, 'diff --git a/x b/x\n+TOKEN=' + F.GITHUB_PAT + '\n');
  }, async function () {
    app.vscode.answers.warning.push(undefined);
    await app.vscode.run('pasteshield.scanSecretLeaks');
  });
  assert.match(app.vscode.shown.warning.pop(), /in 1 of 1 target\(s\): x \(GITHUB_TOKEN\)/);
});

function vaultKey(folderPath) {
  return 'pasteshield.vault.' + require('crypto').createHash('sha256').update(folderPath || '(no folder)').digest('hex').slice(0, 16);
}

function savedVault(ageHours, mappings) {
  return JSON.stringify({ savedAt: Date.now() - ageHours * 3600 * 1000, mappings: mappings });
}

test('persisted vault: off by default, the keychain is never touched (#16)', async function () {
  var app = await start(undefined, { failSecrets: true });
  await vaultSecret(app);
  await app.vscode.run('pasteshield.clearSessionVault');
  await fv.settle();
  assert.deepEqual(app.vscode.shown.warning, []);
  assert.equal(app.vscode.shown.info.pop(), 'PasteShield: Cleared 1 vaulted placeholder mapping(s) from memory.');
});

/** Runs Sanitize Current Editor -> Replace on `text` and returns the editor. */
async function maskEditor(app, text) {
  var editor = app.vscode.window.activeTextEditor = fv.createEditor(text);
  app.vscode.answers.warning.push('Replace');
  await app.vscode.run('pasteshield.sanitizeCurrentEditor');
  assert.match(editor.document.text, /=<ENV_SECRET_\d+>$/);
  return editor;
}

test('a file masked before a reload or a Clear never gets the value of a later secret (#218)', async function () {
  for (var how of ['reload', 'clear', 'reload with the keychain vault']) {
    var keychain = how === 'reload with the keychain vault';
    var setup = { config: { persistVault: keychain } };
    var app = await start(setup, { randomNumbers: true });
    var first = await maskEditor(app, 'DB_PASSWORD=Winter2026pwX');
    var masked = first.document.text;
    await fv.settle();
    if (how === 'clear') {
      await app.vscode.run('pasteshield.clearSessionVault');
    } else {
      app = await start(setup, { randomNumbers: true, secrets: Object.fromEntries(app.context.secretStore), globalState: Object.fromEntries(app.context.store) });
    }
    var second = await maskEditor(app, 'API_PASSWORD=Other9xKqZw7');

    app.vscode.window.activeTextEditor = first;
    app.vscode.shown.info.length = 0;
    await app.vscode.run('pasteshield.restorePlaceholders');
    assert.equal(first.document.text, keychain ? 'DB_PASSWORD=Winter2026pwX' : masked, how);
    assert.match(app.vscode.shown.info[0], keychain ? /Restored 1 placeholder/ : /came from an earlier session, so their real values are gone/, how);

    app.vscode.window.activeTextEditor = second;
    await app.vscode.run('pasteshield.restorePlaceholders');
    assert.equal(second.document.text, 'API_PASSWORD=Other9xKqZw7', how);
  }
});

test('persisted vault: when on, mappings survive a reload and Clear deletes them (#16)', async function () {
  var dir = folder('persist-ws');
  var setup = { config: { persistVault: true }, workspaceFolders: [{ uri: uri(dir) }] };
  var app = await start(setup);
  var token = await vaultSecret(app);
  await fv.settle();
  var stored = JSON.parse(app.context.secretStore.get(vaultKey(dir)));
  assert.deepEqual(stored.mappings, [{ placeholder: token, category: 'OPENAI_KEY', secret: F.OPENAI_KEY }]);
  assert.match(app.vscode.window.statusBar.tooltip, /mapped in memory and your OS keychain/);
  assert.equal(app.context.store.get('pasteshield.vaultStoredInKeychain'), true);

  var reloaded = await start(setup, { secrets: Object.fromEntries(app.context.secretStore), globalState: Object.fromEntries(app.context.store) });
  reloaded.vscode.clipboard.text = 'reply ' + token;
  reloaded.vscode.answers.info.push(undefined);
  await reloaded.vscode.run('pasteshield.restoreFromClipboard');
  assert.equal(reloaded.vscode.clipboard.text, 'reply ' + F.OPENAI_KEY);

  await reloaded.vscode.run('pasteshield.clearSessionVault');
  await fv.settle();
  assert.equal(reloaded.context.secretStore.size, 0);
  assert.equal(reloaded.vscode.shown.info.pop(), 'PasteShield: Cleared 1 vaulted placeholder mapping(s) from memory and your OS keychain.');
});

test('persisted vault: expired or unreadable copies are deleted, and turning the setting off deletes it (#16)', async function () {
  var mappings = [{ placeholder: '<OPENAI_KEY_1>', category: 'OPENAI_KEY', secret: F.OPENAI_KEY }];
  var expired = await start({ config: { persistVault: true, persistVaultHours: 'soon' } }, { secrets: { [vaultKey()]: savedVault(25, mappings) } });
  assert.equal(expired.context.secretStore.size, 0);
  assert.equal(expired.vscode.window.statusBar.text, '$(shield) PasteShield');

  var corrupt = await start({ config: { persistVault: true } }, { secrets: { [vaultKey()]: '{nope' } });
  assert.equal(corrupt.context.secretStore.size, 0);

  var app = await start({ config: { persistVault: true, persistVaultHours: 48 } }, { secrets: { [vaultKey()]: savedVault(25, mappings) }, globalState: { 'pasteshield.vaultStoredInKeychain': true } });
  app.vscode.clipboard.text = '<OPENAI_KEY_1>';
  app.vscode.answers.info.push(undefined);
  await app.vscode.run('pasteshield.restoreFromClipboard');
  assert.equal(app.vscode.clipboard.text, F.OPENAI_KEY);
  app.vscode.changeConfig('pasteshield.redactEmails', false);
  await fv.settle();
  assert.equal(app.context.secretStore.size, 1);
  app.vscode.changeConfig('pasteshield.persistVault', false);
  await fv.settle();
  assert.equal(app.context.secretStore.size, 0);
  assert.match(app.vscode.window.statusBar.tooltip, /mapped in RAM/);

  var leftover = await start(undefined, { secrets: { [vaultKey()]: savedVault(1, mappings) }, globalState: { 'pasteshield.vaultStoredInKeychain': true } });
  assert.equal(leftover.context.secretStore.size, 0);
});

test('persisted vault: a locked keychain falls back to memory with a warning (#16)', async function () {
  var app = await start({ config: { persistVault: true } }, { failSecrets: true });
  assert.match(app.vscode.shown.warning.pop(), /Could not reach your OS keychain/);
  var token = await vaultSecret(app);
  await fv.settle();
  assert.deepEqual(app.vscode.shown.warning, []);
  app.vscode.clipboard.text = token;
  app.vscode.answers.info.push(undefined);
  await app.vscode.run('pasteshield.restoreFromClipboard');
  assert.equal(app.vscode.clipboard.text, F.OPENAI_KEY);
});

test('persisted vault: restore offers the keychain once for placeholders from an earlier session (#16)', async function () {
  var question = /came from an earlier session/;
  var yes = await start();
  yes.vscode.clipboard.text = 'reply <OPENAI_KEY_1>';
  yes.vscode.answers.info.push('Yes');
  await yes.vscode.run('pasteshield.restoreFromClipboard');
  assert.match(yes.vscode.shown.info.pop(), question);
  assert.deepEqual(yes.vscode.configUpdates, [{ key: 'persistVault', value: true, target: yes.vscode.ConfigurationTarget.Global }]);
  var token = await vaultSecret(yes);
  await fv.settle();
  assert.equal(yes.context.secretStore.size, 1);
  yes.vscode.clipboard.text = token + ' <GITHUB_TOKEN_4>';
  yes.vscode.answers.info.push(undefined);
  await yes.vscode.run('pasteshield.restoreFromClipboard');
  assert.equal(yes.vscode.clipboard.text, F.OPENAI_KEY + ' <GITHUB_TOKEN_4>');

  var later = await start();
  later.vscode.window.activeTextEditor = fv.createEditor('see <OPENAI_KEY_1>');
  later.vscode.clipboard.text = '';
  later.vscode.answers.info.push('Not now');
  await later.vscode.run('pasteshield.restorePlaceholders');
  assert.match(later.vscode.shown.info.pop(), question);
  await vaultSecret(later);
  later.vscode.clipboard.text = '<OPENAI_KEY_9>';
  later.vscode.window.activeTextEditor = undefined;
  await later.vscode.run('pasteshield.restorePlaceholders');
  assert.match(later.vscode.shown.info.pop(), /No matching session vault placeholders/);
  assert.equal(later.context.store.get('pasteshield.persistVaultOffer'), undefined);

  var never = await start();
  await vaultSecret(never);
  never.vscode.clipboard.text = '<OPENAI_KEY_9>';
  never.vscode.answers.info.push('Never');
  await never.vscode.run('pasteshield.restoreFromClipboard');
  assert.match(never.vscode.shown.info.pop(), question);
  assert.equal(never.context.store.get('pasteshield.persistVaultOffer'), 'never');
  assert.deepEqual(never.vscode.configUpdates, []);
});

test('Open a sample shows a fake .env whose every value the clipboard step masks (#41)', async function () {
  var app = await start({});
  await app.vscode.run('pasteshield.openSample');
  var doc = app.vscode.shown.documents[0];
  assert.equal(doc.language, 'properties');
  var values = doc.content.split('\n').filter(function (l) { return /^[A-Z_]+=/.test(l); }).map(function (l) { return l.slice(l.indexOf('=') + 1); });
  assert.equal(values.length, 4);
  app.vscode.clipboard.text = doc.content;
  await app.vscode.run('pasteshield.sanitizeClipboard');
  values.forEach(function (v) { assert.equal(app.vscode.clipboard.text.indexOf(v), -1, v); });
  assert.equal((app.vscode.clipboard.text.match(/<[A-Z_]+_1>/g) || []).length, 4);
});

/** Runs `fn` with `home` as the home folder (MCP configs, #133) and no CODEX_HOME or APPDATA. */
async function withHome(home, fn) {
  var saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CODEX_HOME: process.env.CODEX_HOME, APPDATA: process.env.APPDATA };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.CODEX_HOME;
  delete process.env.APPDATA;
  try {
    return await fn();
  } finally {
    Object.keys(saved).forEach(function (k) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    });
  }
}

function mcpJson(group, env) {
  return JSON.stringify({ [group]: { github: { command: 'npx', env: env } } }, null, 2) + '\n';
}

/** Every message and pick shown, without the user's own files opened in the editor. */
function shownText(app) {
  var s = app.vscode.shown;
  return JSON.stringify({ info: s.info, warning: s.warning, error: s.error, picks: s.picks }, function (k, v) { return k === 'items' ? v.map(function (i) { return [i.label, i.description, i.detail]; }) : v; });
}

test('MCP config check (#133): reports no files, clean files and files it cannot parse', async function () {
  var home = folder('mcp-home-empty');
  await withHome(home, async function () {
    var app = await start();
    await app.vscode.run('pasteshield.checkMcpConfigs');
    assert.match(app.vscode.shown.info.pop(), /No MCP config files found for VS Code, Cursor, Windsurf, Claude Desktop, Claude Code, Gemini CLI or Codex/);
    h.writeTree(home, {
      '.cursor/mcp.json': mcpJson('mcpServers', { GITHUB_TOKEN: '${env:GITHUB_TOKEN}', DEBUG: '1' }),
      '.gemini/settings.json': '{ "mcpServers": ',
      '.claude.json': '{"x": "' + 'a'.repeat(1024 * 1024) + '"}'
    });
    await app.vscode.run('pasteshield.checkMcpConfigs');
    assert.equal(app.vscode.shown.info.pop(), 'PasteShield: Checked 1 MCP config file(s): no keys written as plain text. Not checked (could not parse): ' +
      path.join('~', '.gemini', 'settings.json') + '.');
    fs.rmSync(path.join(home, '.gemini'), { recursive: true });
    await app.vscode.run('pasteshield.checkMcpConfigs');
    assert.equal(app.vscode.shown.info.pop(), 'PasteShield: Checked 1 MCP config file(s): no keys written as plain text.');
  });
});

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).reduce(function (all, e) {
    var p = path.join(dir, e.name);
    return all.concat(e.isDirectory() ? filesUnder(p) : [p]);
  }, []);
}

test('MCP config check (#133, #150): lists every key masked, opens it, and the VS Code fix writes inputs after a diff, backed up outside the project', async function () {
  var home = folder('mcp-home-hits');
  var ws = folder('mcp-ws-hits');
  var vscodeFile = path.join(ws, '.vscode', 'mcp.json');
  var original = '{\n  // my servers\n' + mcpJson('servers', { GITHUB_TOKEN: F.GITHUB_PAT, DEBUG: '1' }).slice(2);
  h.writeTree(ws, { '.vscode/mcp.json': original });
  h.writeTree(home, {
    '.claude.json': JSON.stringify({ projects: { '/p': { mcpServers: { openai: { env: { OPENAI_API_KEY: F.OPENAI_KEY } } } } } }),
    'profile/User/mcp.json': mcpJson('servers', { K: F.OPENAI_KEY })
  });
  await withHome(home, async function () {
    var app = await start({ workspaceFolders: [{ uri: uri(ws) }] });
    var storage = path.join(home, 'profile', 'User', 'globalStorage', 'craftleaf-studio.pasteshield');
    app.context.globalStorageUri = uri(storage);
    var items;
    app.vscode.answers.pick.push(function (list) {
      items = list;
      return list.filter(function (i) { return i.finding && i.finding.client === 'Claude Code'; })[0];
    });
    await app.vscode.run('pasteshield.checkMcpConfigs');
    assert.deepEqual(items.map(function (i) { return i.label; }), [
      '$(wrench) Fix 1 key(s) in ' + path.join('~', 'profile', 'User', 'mcp.json'), '$(key) github · env.K',
      '$(key) openai · env.OPENAI_API_KEY',
      '$(wrench) Fix 1 key(s) in ' + vscodeFile, '$(key) github · env.GITHUB_TOKEN'
    ]);
    assert.equal(items[0].detail, 'Shows the change first and keeps a backup');
    assert.equal(items[3].detail, 'Shows the change first and keeps a backup outside the project');
    assert.match(items[2].detail, /^Claude Code · ~.\.claude\.json:1 · Claude Code expands/);
    assert.match(items[4].description, /^gh•+[A-Za-z0-9]{2} · GITHUB_TOKEN$/);
    assert.match(app.vscode.shown.picks[0].options.placeHolder, /3 MCP server key\(s\) written as plain text in 3 file\(s\)/);
    assert.equal(app.vscode.shown.documents.length, 1, 'the picked key opens its file');

    var diffs = [];
    app.vscode.commands.registerCommand('vscode.diff', function (left, right, title) { diffs.push([left.fsPath, title]); });
    app.vscode.answers.pick.push(function (list) { return list[3]; });
    app.vscode.answers.warning.push(function (msg, opts) {
      assert.deepEqual(opts, { modal: true });
      assert.match(msg, /The current file is backed up to ~.profile.User.globalStorage.craftleaf-studio\.pasteshield.mcp-backups.mcp-ws-hits[^ ]*-vscode-mcp\.json\.bak, outside the project\.$/);
      return 'Apply Fix';
    });
    var buttons;
    app.vscode.answers.info.push(function (msg, show, del) {
      buttons = [show, del];
      var backups = fs.readdirSync(path.join(storage, 'mcp-backups'));
      assert.equal(backups.length, 1);
      assert.match(backups[0], /^mcp-ws-hits.*-[0-9a-f]{12}-vscode-mcp\.json\.bak$/);
      var backup = path.join(storage, 'mcp-backups', backups[0]);
      assert.equal(fs.readFileSync(backup, 'utf8'), original, 'the backup restores the original');
      if (process.platform !== 'win32') assert.equal(fs.statSync(backup).mode & 0o777, 0o600);
      filesUnder(ws).forEach(function (file) {
        assert.equal(fs.readFileSync(file, 'utf8').indexOf(F.GITHUB_PAT), -1, file + ' holds the key');
      });
      return 'Delete Backup';
    });
    await app.vscode.run('pasteshield.checkMcpConfigs');
    assert.deepEqual(diffs, [[vscodeFile, 'PasteShield: mcp.json (current ↔ fixed)']]);
    assert.deepEqual(buttons, ['Show Backup', 'Delete Backup']);
    assert.deepEqual(fs.readdirSync(path.join(storage, 'mcp-backups')), []);
    assert.match(app.vscode.shown.info.pop(), /^PasteShield: Deleted ~.*-vscode-mcp\.json\.bak\.$/);
    assert.equal(fs.existsSync(vscodeFile + '.bak'), false);
    var fixed = fs.readFileSync(vscodeFile, 'utf8');
    assert.equal(fixed.indexOf(F.GITHUB_PAT), -1);
    assert.match(fixed, /\/\/ my servers/);
    assert.match(fixed, /"GITHUB_TOKEN": "\$\{input:github-env-github-token\}"/);
    assert.match(app.vscode.shown.info.pop(), /^PasteShield: Moved 1 key\(s\) out of .*mcp\.json\. VS Code asks for each value the next time the server starts and keeps it in secure storage: github-env-github-token\. The old file is backed up at ~.*-vscode-mcp\.json\.bak: delete it once the server works/);
    var shown = shownText(app);
    [F.GITHUB_PAT, F.OPENAI_KEY].forEach(function (v) { assert.equal(shown.indexOf(v), -1, 'nothing shown unmasked'); });
  });
});

test('MCP config check (#133): Cursor keys move to ${env:NAME}; declined, stale, unfixable and unconfirmed fixes leave the file', async function () {
  var home = folder('mcp-home-fix');
  var cursorFile = path.join(home, '.cursor', 'mcp.json');
  var cursorText = mcpJson('mcpServers', { GITHUB_TOKEN: F.GITHUB_PAT });
  h.writeTree(home, { '.cursor/mcp.json': cursorText });
  await withHome(home, async function () {
    var app = await start();
    app.vscode.commands.registerCommand('vscode.diff', function () {});
    function fix(answer) {
      app.vscode.answers.pick.push(function (list) { return list[0]; });
      app.vscode.answers.warning.push(answer);
      return app.vscode.run('pasteshield.checkMcpConfigs');
    }
    await fix(undefined);
    assert.equal(fs.readFileSync(cursorFile, 'utf8'), cursorText);
    await fix(function () { fs.writeFileSync(cursorFile, cursorText + ' '); return 'Apply Fix'; });
    assert.match(app.vscode.shown.warning.pop(), /changed since the check, so it was not touched/);
    assert.equal(fs.existsSync(cursorFile + '.bak'), false);
    await h.withReplaced(fs, 'writeFileSync', function () {}, function () { return fix('Apply Fix'); });
    assert.match(app.vscode.shown.error.pop(), /does not read back as fixed\. Compare it with ~.\.cursor.mcp\.json\.bak\.$/);
    var revealed = [];
    app.vscode.commands.registerCommand('revealFileInOS', function (target) { revealed.push(target.fsPath); });
    app.vscode.answers.info.push('Show Backup');
    await fix('Apply Fix');
    assert.equal(JSON.parse(fs.readFileSync(cursorFile, 'utf8')).mcpServers.github.env.GITHUB_TOKEN, '${env:GITHUB_TOKEN}');
    assert.match(app.vscode.shown.info.pop(), /Set these variables in your environment, then restart Cursor: GITHUB_TOKEN\. The old file is backed up at ~.\.cursor.mcp\.json\.bak:/);
    assert.deepEqual(revealed, [cursorFile + '.bak']);
    assert.equal(fs.readFileSync(cursorFile + '.bak', 'utf8'), cursorText + ' ', 'the file as it was before the fix');

    // A project without extension storage backs up under ~/.pasteshield; a .bak an older version left is reported.
    var cursorWs = folder('mcp-ws-cursor', { '.cursor/mcp.json': cursorText, '.cursor/mcp.json.bak': cursorText });
    var plain = await start({ workspaceFolders: [{ uri: uri(cursorWs) }] });
    plain.vscode.commands.registerCommand('vscode.diff', function () {});
    var listed;
    plain.vscode.answers.pick.push(function (list) {
      listed = list;
      return list.filter(function (i) { return i.result && i.result.candidate.file === path.join(cursorWs, '.cursor', 'mcp.json'); })[0];
    });
    plain.vscode.answers.warning.push('Apply Fix');
    await plain.vscode.run('pasteshield.checkMcpConfigs');
    var old = listed.filter(function (i) { return i.finding && i.finding.file === path.join(cursorWs, '.cursor', 'mcp.json.bak'); });
    assert.equal(old.length, 1);
    assert.match(old[0].detail, /PasteShield 1\.2\.27 or earlier left in your project/);
    var fallback = fs.readdirSync(path.join(home, '.pasteshield', 'mcp-backups'));
    assert.equal(fallback.length, 1);
    assert.match(fallback[0], /^mcp-ws-cursor.*-cursor-mcp\.json\.bak$/);

    var ws = folder('mcp-ws-bad-inputs', { '.vscode/mcp.json': '{"inputs": {}, "servers": {"a": {"env": {"K": "' + F.GITHUB_PAT + '"}}}}' });
    var other = await start({ workspaceFolders: [{ uri: uri(ws) }] });
    other.vscode.answers.pick.push(function (list) { return list[0]; });
    await other.vscode.run('pasteshield.checkMcpConfigs');
    assert.match(other.vscode.shown.warning.pop(), /No fix keeps .*mcp\.json valid, so it was not changed/);
    other.vscode.answers.pick.push(undefined);
    await other.vscode.run('pasteshield.checkMcpConfigs');
  });
});

test('MCP config notice (#133): opening or saving a config with a plain-text key warns once per file, within the one-prompt rule', async function () {
  var home = folder('mcp-home-notice');
  var ws = folder('mcp-ws-notice', {
    '.vscode/mcp.json': mcpJson('servers', { GITHUB_TOKEN: F.GITHUB_PAT }),
    '.mcp.json': mcpJson('mcpServers', { GITHUB_TOKEN: F.GITHUB_PAT }),
    '.cursor/mcp.json': mcpJson('mcpServers', { DEBUG: '1' })
  });
  function doc(rel, scheme) {
    var file = path.join(ws, rel);
    return { uri: { fsPath: file, scheme: scheme || 'file' }, getText: function () { return fs.readFileSync(file, 'utf8'); } };
  }
  await withHome(home, async function () {
    var app = await start({ workspaceFolders: [{ uri: uri(ws) }] });
    await app.vscode.fireDocument('open', { getText: function () { return ''; } });
    await app.vscode.fireDocument('open', doc('.vscode/mcp.json', 'untitled'));
    await app.vscode.fireDocument('open', doc('.cursor/mcp.json'));
    h.writeTree(ws, { 'README.md': 'x' });
    await app.vscode.fireDocument('open', doc('README.md'));
    assert.deepEqual(app.vscode.shown.warning, []);
    var buttons = [];
    app.vscode.answers.warning.push(function (msg, button) { buttons.push(button); return 'Fix…'; });
    app.vscode.answers.pick.push(undefined);
    await app.vscode.fireDocument('save', doc('.vscode/mcp.json'));
    assert.deepEqual(app.vscode.shown.warning, ['PasteShield: mcp.json holds 1 MCP server key(s) as plain text (github). Any tool or AI agent that reads this file gets them.']);
    assert.equal(app.vscode.shown.picks.length, 1, 'Fix… runs the check');
    await app.vscode.fireDocument('open', doc('.vscode/mcp.json'));
    app.vscode.answers.warning.push(function (msg, button) { buttons.push(button); return undefined; });
    await app.vscode.fireDocument('open', doc('.mcp.json'));
    assert.deepEqual(buttons, ['Fix…', 'Show Keys']);
    assert.equal(app.vscode.shown.warning.length, 2);
    assert.equal(app.vscode.shown.picks.length, 1);

    var busy = await start({ workspaceFolders: [{ uri: uri(ws) }] }, { globalState: NO_OFFER });
    busy.vscode.answers.info.push(undefined, 'Not now');
    await sanitizeClipboard(busy, SECRET_TEXT);
    assert.equal(browserOffers(busy).length, 1);
    await busy.vscode.fireDocument('open', doc('.vscode/mcp.json'));
    assert.deepEqual(busy.vscode.shown.warning, [], 'another prompt kind was shown this session');
  });
});

var AGENT_README = 'https://github.com/963239327/pasteshield-secret-sanitizer#protect-ai-coding-agents-claude-code--cursor--codex--opencode';
var VERSION = require('../sanitizer-core').VERSION;

/** A PATH with a fake npx (or none), and an agent home with `files`, for the agent hooks command (#134). */
async function withAgents(label, files, npx, fn) {
  var home = folder('agents-' + label, files);
  var bin = folder('agents-bin-' + label, npx ? { [npx]: '' } : { '.keep': '' });
  return h.withEnv({ PATH: path.delimiter + bin }, function () {
    return withHome(home, function () { return fn(home); });
  });
}

test('agent hooks command (#134): without npx it says so and links the instructions; it never fails silently', async function () {
  await withAgents('no-node', { '.claude/.keep': '' }, null, async function () {
    var app = await start();
    app.vscode.answers.error.push('Open Instructions');
    await app.vscode.run('pasteshield.protectAgents');
    assert.match(app.vscode.shown.error[0], /npx is not on your PATH\. Install Node\.js 16 or later/);
    assert.deepEqual(app.vscode.shown.external, [AGENT_README]);
    await h.withEnv({ PATH: undefined }, function () { return app.vscode.run('pasteshield.protectAgents'); });
    assert.equal(app.vscode.shown.error.length, 2);
    assert.equal(app.vscode.shown.external.length, 1);
    assert.deepEqual(app.vscode.shown.terminals, []);
  });
  await withAgents('win', {}, 'npx.cmd', function () {
    var saved = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    return (async function () {
      var app = await start();
      app.vscode.answers.pick.push(undefined);
      await app.vscode.run('pasteshield.protectAgents');
      assert.deepEqual(app.vscode.shown.error, []);
      assert.equal(app.vscode.shown.picks.length, 1, 'npx.cmd counts on Windows');
    })().finally(function () { Object.defineProperty(process, 'platform', saved); });
  });
});

test('agent hooks command (#134): ticks the agents found without hooks and runs the CLI for each in a visible terminal', async function () {
  var files = { '.claude/.keep': '', '.codex/.keep': '', '.cursor/hooks.json': '{"hooks":{"stop":[{"command":"npx --yes pasteshield@1.0.0 hook cursor"}]}}' };
  await withAgents('user', files, 'npx', async function () {
    var app = await start();
    var agents;
    app.vscode.answers.pick.push(function (modes) {
      assert.deepEqual(modes.map(function (m) { return m.label; }), ['$(shield) Install for me', '$(trash) Remove for me']);
      return modes[0];
    }, function (items, options) {
      agents = items;
      assert.equal(options.canPickMany, true);
      return items.filter(function (i) { return i.picked; });
    });
    await app.vscode.run('pasteshield.protectAgents');
    assert.deepEqual(agents.map(function (i) { return [i.label, i.description, i.picked]; }), [
      ['Claude Code', 'not installed', true], ['Codex', 'not installed', true], ['Cursor', 'installed', false],
      ['Copilot CLI', 'not found', false], ['Gemini CLI', 'not found', false], ['OpenCode', 'not found', false]
    ]);
    assert.equal(agents[0].detail, path.join('~', '.claude', 'settings.json'));
    var terminal = app.vscode.shown.terminals[0];
    assert.equal(terminal.shown, true);
    assert.equal(terminal.options.cwd, undefined);
    assert.deepEqual(terminal.sent, [
      'npx --yes pasteshield@' + VERSION + ' hook install --claude',
      'npx --yes pasteshield@' + VERSION + ' hook install --codex'
    ]);
    assert.equal(app.vscode.shown.info.pop(), 'PasteShield: Installing the agent hooks in the terminal; your other hooks are kept. Files: ' +
      path.join('~', '.claude', 'settings.json') + ', ' + path.join('~', '.codex', 'hooks.json') +
      '. Codex runs them only after you trust them: open /hooks in Codex.');

    app.vscode.answers.pick.push(undefined);
    await app.vscode.run('pasteshield.protectAgents');
    app.vscode.answers.pick.push(function (modes) { return modes[1]; }, function (items) {
      assert.deepEqual(items.filter(function (i) { return i.picked; }).map(function (i) { return i.label; }), ['Cursor']);
      return [];
    });
    await app.vscode.run('pasteshield.protectAgents');
    app.vscode.answers.pick.push(function (modes) { return modes[0]; }, undefined);
    await app.vscode.run('pasteshield.protectAgents');
    assert.equal(app.vscode.shown.terminals.length, 1, 'nothing runs without a pick');
  });
});

test('agent hooks command (#134): project installs and removals run in the project folder with --project', async function () {
  var ws = folder('agents-ws');
  await withAgents('project', { '.config/opencode/.keep': '' }, 'npx', async function () {
    var app = await start({ workspaceFolders: [{ uri: uri(ws) }] });
    app.vscode.answers.pick.push(function (modes) {
      assert.equal(modes.length, 4);
      assert.equal(modes[1].description, 'Shared with your team through ' + path.basename(ws));
      return modes[3];
    }, function (items) { return items.filter(function (i) { return i.label === 'OpenCode' || i.label === 'Codex'; }); });
    await app.vscode.run('pasteshield.protectAgents');
    var terminal = app.vscode.shown.terminals[0];
    assert.equal(terminal.options.cwd, ws);
    assert.deepEqual(terminal.sent, [
      'npx --yes pasteshield@' + VERSION + ' hook uninstall --codex --project',
      'npx --yes pasteshield@' + VERSION + ' hook uninstall --opencode --project'
    ]);
    assert.match(app.vscode.shown.info.pop(), /^PasteShield: Removing the agent hooks .*Files: .*\.codex.hooks\.json, .*\.opencode.plugins.pasteshield\.js\. Restart OpenCode to unload the plugin\.$/);

    app.vscode.answers.pick.push(function (modes) { return modes[1]; }, function (items) { return [items[5]]; });
    await app.vscode.run('pasteshield.protectAgents');
    assert.match(app.vscode.shown.info.pop(), /^PasteShield: Installing .*Restart OpenCode to load the plugin\. Recommended the VS Code extension to teammates: .*\.vscode.extensions\.json$/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ws, '.vscode', 'extensions.json'), 'utf8')).recommendations, ['craftleaf-studio.pasteshield-ai-secret-sanitizer']);
    app.vscode.answers.pick.push(function (modes) { return modes[0]; }, function (items) { return [items[4]]; });
    await app.vscode.run('pasteshield.protectAgents');
    assert.match(app.vscode.shown.info.pop(), /Files: .*\.gemini.settings\.json\.$/, 'a user-level install writes nothing into the repo');
  });
});

test('agent hooks offer (#134): once after a sanitize that masked something, only when an agent here lacks the hooks', async function () {
  var quiet = Object.assign({ 'pasteshield.browserOffer': 0 }, NO_OFFER);
  function offers(app) {
    return app.vscode.shown.info.filter(function (m) { return /with free agent hooks\.$/.test(m); });
  }
  await withAgents('offer-none', { '.cursor/hooks.json': '{"hooks":{"stop":[{"command":"pasteshield hook cursor"}]}}' }, 'npx', async function () {
    var app = await start(undefined, { globalState: quiet });
    await sanitizeClipboard(app, SECRET_TEXT);
    assert.deepEqual(offers(app), []);
    assert.equal(app.context.store.get('pasteshield.agentOffer'), undefined, 'asks later once an agent appears');
  });
  await withAgents('offer', { '.claude/.keep': '', '.gemini/.keep': '' }, 'npx', async function () {
    var browserFirst = await start(undefined, { globalState: NO_OFFER });
    browserFirst.vscode.answers.info.push(undefined, undefined);
    await sanitizeClipboard(browserFirst, SECRET_TEXT);
    assert.equal(browserOffers(browserFirst).length, 1);
    assert.deepEqual(offers(browserFirst), [], 'one prompt kind per session');

    var app = await start(undefined, { globalState: quiet });
    await sanitizeClipboard(app, 'nothing secret here');
    assert.deepEqual(offers(app), []);
    app.vscode.answers.info.push(undefined, function (msg, a, b) {
      assert.deepEqual([a, b], ['Protect Agents…', 'Not now']);
      return 'Protect Agents…';
    });
    app.vscode.answers.pick.push(undefined);
    await sanitizeClipboard(app, SECRET_TEXT);
    assert.deepEqual(offers(app), ['PasteShield can also mask the secrets Claude Code, Gemini CLI read from your files and commands, with free agent hooks.']);
    assert.equal(app.vscode.shown.picks.length, 1, 'Protect Agents… opens the command');
    assert.equal(app.context.store.get('pasteshield.agentOffer'), 0);
    await sanitizeClipboard(app, SECRET_TEXT);
    var later = await start(undefined, { globalState: Object.assign({ 'pasteshield.agentOffer': 0 }, quiet) });
    later.vscode.answers.info.push(undefined, 'Not now');
    await sanitizeClipboard(later, SECRET_TEXT);
    assert.equal(offers(app).length + offers(later).length, 1);
  });
});
