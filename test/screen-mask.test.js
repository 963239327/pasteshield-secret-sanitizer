'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var path = require('node:path');

var h = require('./helpers/harness');
var F = require('./helpers/fixtures');
var gumroad = require('./helpers/fake-gumroad');
var fv = require('./helpers/fake-vscode');
var ScreenMask = require('../vscode-extension/screen-mask');

process.env.HOME = process.env.USERPROFILE = h.scratchDir('home-screen-mask');

/** The text each masked range covers. */
function masked(text, ranges) {
  return ranges.map(function (r) { return Array.isArray(r) ? text.slice(r[0], r[1]) : text.slice(r.start, r.end); });
}

async function start(setup) {
  var vscode = fv.createVscode(setup);
  var ext = fv.loadExtension(vscode);
  var context = fv.createContext();
  await h.withFetch(gumroad.createFakeGumroad().fetch, async function () {
    ext.activate(context);
    await fv.settle();
  });
  return { vscode: vscode, context: context };
}

test('credential files are .env*, .npmrc, .pypirc, credentials, *.tfvars, secrets*, appsettings*.json and docker-compose*.yml (#161)', function () {
  ['.env', '.env.local', '.env.production', '/p/.npmrc', '.pypirc', path.join('home', '.aws', 'credentials'), 'prod.tfvars',
    'secrets.yaml', 'secrets.dev.yml', 'secrets.json', 'appsettings.json', 'appsettings.Development.json',
    'docker-compose.yml', 'docker-compose.override.yaml'].forEach(function (f) {
    assert.equal(ScreenMask.isCredentialFile(f), true, f);
  });
  ['app.js', 'README.md', 'env.js', 'package.json', 'settings.json', 'tfvars.md', 'my-secrets.txt', 'Untitled-1', '', undefined]
    .forEach(function (f) { assert.equal(ScreenMask.isCredentialFile(f), false, String(f)); });
});

test('ranges cover only the values, every occurrence, each line of a key, and never the key names (#161)', function () {
  var env = 'OPENAI_API_KEY=' + F.OPENAI_KEY + '\r\nPLAIN=hello\r\nCOPY=' + F.OPENAI_KEY + '\r\nDATABASE_URL=' + F.DB_URI + '\r\n';
  assert.deepEqual(masked(env, ScreenMask.findSecretRanges(env)), [F.OPENAI_KEY, F.OPENAI_KEY, F.DB_URI]);

  var yaml = 'db:\n  password: ' + 'TestOnly!Pass1' + '\napi:\n  token: ' + F.GITHUB_PAT + '\n';
  assert.deepEqual(masked(yaml, ScreenMask.findSecretRanges(yaml)), ['TestOnly!Pass1', F.GITHUB_PAT]);

  var json = '{\n  "ConnectionStrings": { "Db": "' + F.AZURE_SQL + '" },\n  "Stripe": { "Key": "' + F.STRIPE_KEY + '" }\n}\n';
  var jsonMasked = masked(json, ScreenMask.findSecretRanges(json));
  assert.ok(jsonMasked.some(function (m) { return m.indexOf('TestOnly!Pass1') !== -1; }), jsonMasked.join(' | '));
  assert.ok(jsonMasked.indexOf(F.STRIPE_KEY) !== -1);
  assert.ok(jsonMasked.every(function (m) { return !/ConnectionStrings|"Stripe"|"Key"/.test(m); }));

  var npmrc = '//registry.npmjs.org/:_authToken=' + F.NPM_TOKEN + '\nregistry=https://registry.npmjs.org/\n';
  assert.deepEqual(masked(npmrc, ScreenMask.findSecretRanges(npmrc)), [F.NPM_TOKEN]);

  var pem = 'NAME=deploy\nKEY="' + F.PEM + '"\n';
  var pemLines = masked(pem, ScreenMask.findSecretRanges(pem));
  assert.equal(pemLines.length, F.PEM.split('\n').length, 'one range per line of the key');
  assert.equal(pemLines.join('\n'), F.PEM);

  var pgp = 'SIGNING_KEY="' + F.PGP + '"\n';
  var pgpLines = masked(pgp, ScreenMask.findSecretRanges(pgp));
  assert.equal(pgpLines.join('\n'), F.PGP.split('\n').filter(Boolean).join('\n'), 'blank lines inside a key get no dots');
  var crlf = pgp.replace(/\n/g, '\r\n');
  assert.equal(masked(crlf, ScreenMask.findSecretRanges(crlf)).join('\n'), pgpLines.join('\n'), 'CRLF line ends stay outside the dots');

  assert.deepEqual(ScreenMask.findSecretRanges('# nothing secret\nPORT=8080\n'), []);
  assert.deepEqual(ScreenMask.findSecretRanges(''), []);
});

test('only the places the sanitizer replaced are hidden: names equal to a value stay visible (#161)', function () {
  var compose = 'services:\n  postgres:\n    image: postgres:16\n    environment:\n      POSTGRES_USER: postgres\n      POSTGRES_PASSWORD: postgres\n';
  assert.deepEqual(ScreenMask.findSecretRanges(compose), [[compose.lastIndexOf('postgres'), compose.length - 1]]);

  var volume = 'environment:\n  MINIO_ROOT_PASSWORD: minio123\nvolumes:\n  - minio123-data:/data\n';
  assert.deepEqual(ScreenMask.findSecretRanges(volume), [[volume.indexOf('minio123'), volume.indexOf('minio123') + 8]]);

  var json = '{\n  "Orders": { "Name": "Orders" },\n  "Password": "Orders"\n}\n';
  assert.deepEqual(ScreenMask.findSecretRanges(json), [[json.lastIndexOf('Orders'), json.lastIndexOf('Orders') + 6]]);

  var twice = 'postgres:\n  DB_PASSWORD: postgres\n  POSTGRES_PASSWORD: postgres\n';
  var first = twice.indexOf('postgres', 9);
  assert.deepEqual(ScreenMask.findSecretRanges(twice), [[first, first + 8], [twice.length - 9, twice.length - 1]], 'detected twice, hidden twice');
});

test('text that already holds a placeholder still has every value hidden (#161)', function () {
  var text = 'NOTE=<OPENAI_KEY_1>\nOPENAI_API_KEY=' + F.OPENAI_KEY + '\n';
  assert.ok(masked(text, ScreenMask.findSecretRanges(text)).indexOf(F.OPENAI_KEY) !== -1);
});

test('a value that is not in the text verbatim fails closed: its line, else every line\'s value side, stays hidden (#161)', function () {
  function fakeVault(sanitizedText, value) {
    return function () {
      return {
        tokenToSecret: { '<X_1>': value },
        sanitize: function () { return { sanitizedText: sanitizedText, placeholdersUsed: ['<X_1>'] }; }
      };
    };
  }
  var text = 'A=1\nPASSWORD = "esc\\"aped"\nB=2\n';
  assert.deepEqual(masked(text, ScreenMask.findSecretRanges(text, fakeVault('A=1\nPASSWORD = "<X_1>"\nB=2\n', 'esc"aped'))),
    ['esc\\"aped"']);
  // No line starts with the text before the placeholder (or that text is blank): every line's value side.
  assert.deepEqual(masked(text, ScreenMask.findSecretRanges(text, fakeVault('<X_1>', 'gone'))),
    ['1', ' "esc\\"aped"', '2']);
  assert.deepEqual(masked('plain line\nK: v', ScreenMask.findSecretRanges('plain line\nK: v', fakeVault('Q=<X_1>', ''))),
    ['plain line', ' v']);
});

test('a sanitized text that does not line up with the original hides every occurrence (#161)', function () {
  var text = 'db: pw1\npass: pw1';
  [
    ['cut short', 'db: pw1\npass:'],
    ['longer than the original', text + '<X_1>'],
    ['same length, other text', 'DB: pw1\npass: <X_1>']
  ].forEach(function (c) {
    var vault = function () {
      return { tokenToSecret: { '<X_1>': 'pw1' }, sanitize: function () { return { sanitizedText: c[1], placeholdersUsed: ['<X_1>'] }; } };
    };
    assert.deepEqual(masked(text, ScreenMask.findSecretRanges(text, vault)), ['pw1', 'pw1'], c[0]);
  });
  var noValue = function () {
    return { tokenToSecret: {}, sanitize: function () { return { sanitizedText: 'pass: <X_1>', placeholdersUsed: ['<X_1>'] }; } };
  };
  assert.deepEqual(masked('pass: pw1', ScreenMask.findSecretRanges('pass: pw1', noValue)), ['pw1'], 'no value kept for the placeholder');
});

test('a value inside another value is merged into one range (#161)', function () {
  var text = 'U=postgres://u:Secret99@h\n';
  var vault = function () {
    return {
      tokenToSecret: { '<A_1>': 'Secret99', '<B_1>': 'postgres://u:Secret99@h' },
      sanitize: function () { return { sanitizedText: 'URL=<B_1>\n', placeholdersUsed: ['<A_1>', '<B_1>'] }; }
    };
  };
  assert.deepEqual(masked(text, ScreenMask.findSecretRanges(text, vault)), ['postgres://u:Secret99@h']);
});

test('lineWindow snaps a visible span plus margin to whole lines (#161)', function () {
  var text = 'l0\nl1\nl2\nl3\nl4';
  assert.deepEqual(ScreenMask.lineWindow(text, 2, 2, 1), { start: 3, end: 11 });
  assert.equal(text.slice(3, 11), 'l1\nl2\nl3');
  assert.deepEqual(ScreenMask.lineWindow(text, 0, 1, 0), { start: 0, end: 5 });
  assert.deepEqual(ScreenMask.lineWindow(text, 4, 4, 9), { start: 0, end: text.length });
});

test('the extension hides values in visible credential files on activation, on show, after edits; the toggle and settings turn it off (#161)', async function () {
  var env = fv.createEditor('OPENAI_API_KEY=' + F.OPENAI_KEY + '\n', null, { fileName: '/w/.env' });
  var code = fv.createEditor('const k = "' + F.GITHUB_PAT + '";\n', null, { fileName: '/w/app.js' });
  var app = await start({ visibleEditors: [env, code], answers: { pick: [] } });
  var type = app.vscode.window.decorationTypes[0];
  assert.equal(type.options.opacity, '0');
  assert.equal(type.options.color, 'transparent');
  assert.equal(type.options.before.contentText, ScreenMask.DOTS);
  assert.deepEqual(masked(env.document.text, env.decorations), [F.OPENAI_KEY], 'masked at activation, no delay');
  assert.deepEqual(code.decorations, [], 'other files stay unmasked by default');
  assert.match(app.vscode.window.statusBar.tooltip, /Hide secrets on screen: on/);

  var later = fv.createEditor('token: ' + F.SLACK_TOKEN + '\n', null, { fileName: '/w/secrets.yaml' });
  app.vscode.window.visibleTextEditors = [env, code, later];
  app.vscode.fireEditor('visible', [later]);
  assert.deepEqual(masked(later.document.text, later.decorations), [F.SLACK_TOKEN]);

  env.document.text += 'GITHUB_TOKEN=' + F.GITHUB_PAT + '\n';
  app.vscode.fireEditor('change', { document: env.document });
  app.vscode.fireEditor('change', { document: env.document });
  assert.equal(env.decorations.length, 1, 'edits wait for the debounce');
  await new Promise(function (resolve) { setTimeout(resolve, 200); });
  assert.deepEqual(masked(env.document.text, env.decorations), [F.OPENAI_KEY, F.GITHUB_PAT]);

  app.vscode.changeConfig('pasteshield.hideOnScreen.allFiles', true);
  assert.deepEqual(masked(code.document.text, code.decorations), [F.GITHUB_PAT]);
  app.vscode.changeConfig('pasteshield.hideOnScreen.allFiles', false);
  assert.deepEqual(code.decorations, []);
  app.vscode.changeConfig('pasteshield.other', 1);

  app.vscode.answers.pick.push(function (items) {
    return items.filter(function (i) { return i.cmd === 'pasteshield.toggleHideOnScreen'; })[0];
  });
  await app.vscode.run('pasteshield.showMenu');
  assert.match(app.vscode.shown.picks.pop().items.filter(function (i) { return i.cmd === 'pasteshield.toggleHideOnScreen'; })[0].label,
    /Hide Secrets on Screen: On/);
  assert.match(app.vscode.shown.info.pop(), /shown on screen again/);
  assert.deepEqual(app.vscode.configUpdates.pop(), { key: 'hideOnScreen.enabled', value: false, target: app.vscode.ConfigurationTarget.Global });
  assert.deepEqual(env.decorations, []);
  assert.match(app.vscode.window.statusBar.tooltip, /Hide secrets on screen: off/);

  app.vscode.answers.pick.push(undefined);
  await app.vscode.run('pasteshield.showMenu');
  assert.match(app.vscode.shown.picks.pop().items.filter(function (i) { return i.cmd === 'pasteshield.toggleHideOnScreen'; })[0].label,
    /Hide Secrets on Screen: Off/);
  await app.vscode.run('pasteshield.toggleHideOnScreen');
  assert.match(app.vscode.shown.info.pop(), /now hidden on screen/);
  assert.deepEqual(masked(env.document.text, env.decorations), [F.OPENAI_KEY, F.GITHUB_PAT]);

  // A pending edit timer is cleared when the extension is disposed.
  app.vscode.fireEditor('change', { document: later.document });
  app.context.subscriptions.forEach(function (s) { if (s && typeof s.dispose === 'function') s.dispose(); });
});

[false, true].forEach(function (inWorkspace) {
  test('the toggle changes and reports the workspace value when it is ' + inWorkspace + ' (#161)', async function () {
    var env = fv.createEditor('OPENAI_API_KEY=' + F.OPENAI_KEY + '\n', null, { fileName: '/w/.env' });
    var app = await start({ visibleEditors: [env], workspaceConfig: { 'hideOnScreen.enabled': inWorkspace } });
    for (var on of [!inWorkspace, inWorkspace]) {
      await app.vscode.run('pasteshield.toggleHideOnScreen');
      assert.match(app.vscode.shown.info.pop(), on ? /now hidden on screen/ : /shown on screen again/);
      assert.deepEqual(masked(env.document.text, env.decorations), on ? [F.OPENAI_KEY] : []);
      assert.deepEqual(app.vscode.configUpdates.pop(), { key: 'hideOnScreen.enabled', value: on, target: app.vscode.ConfigurationTarget.Workspace });
    }
  });
});

test('large files are masked around the visible lines and again on scroll (#161)', async function () {
  var lines = [];
  for (var i = 0; i < 2000; i++) lines.push('SETTING_' + i + '=value ' + i);
  lines[10] = 'TOP_KEY=' + F.OPENAI_KEY;
  lines[1500] = 'FAR_KEY=' + F.GITHUB_PAT;
  var text = lines.join('\n');
  var editor = fv.createEditor(text, null, { fileName: '.env', visibleRanges: [{ start: { line: 0 }, end: { line: 40 } }] });
  var vscode = fv.createVscode({ visibleEditors: [editor] });
  var context = fv.createContext();
  ScreenMask.register(vscode, context, { fullScanLimit: 1000, margin: 100 });
  assert.deepEqual(masked(text, editor.decorations), [F.OPENAI_KEY], 'only the visible window is scanned');

  editor.visibleRanges = [{ start: { line: 1480 }, end: { line: 1520 } }, { start: { line: 1490 }, end: { line: 1510 } }];
  vscode.fireEditor('ranges', { textEditor: editor });
  assert.deepEqual(masked(text, editor.decorations), [F.GITHUB_PAT]);

  var small = fv.createEditor('A=' + F.OPENAI_KEY, null, { fileName: '.env' });
  small.decorations = 'untouched';
  vscode.fireEditor('ranges', { textEditor: small });
  assert.equal(small.decorations, 'untouched', 'small files are scanned whole, so scrolling changes nothing');
});
