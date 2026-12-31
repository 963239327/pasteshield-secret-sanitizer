'use strict';

// scripts/pack-browser.mjs (#65): the browser extension's build, audit and reproducible ZIPs.

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var cp = require('node:child_process');

var h = require('./helpers/harness');

var ROOT = path.join(__dirname, '..');
var SCRATCH = h.scratchDir('pack-browser');
var VERSION = require('../package.json').version;

function load() { return import('../scripts/pack-browser.mjs'); }

/** A minimal checkout with the extension sources, for builds that must not touch dist/. */
function tempRoot(name, edit) {
  var root = path.join(SCRATCH, name);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  fs.cpSync(path.join(ROOT, 'browser-extension'), path.join(root, 'browser-extension'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'sanitizer-core.js'), path.join(root, 'sanitizer-core.js'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(root, 'package.json'));
  if (edit) edit(root);
  return root;
}

test('pack-browser: builds both targets clean and byte-identical', async function () {
  var pack = await load();
  var root = tempRoot('clean');
  var logs = [];
  assert.equal(pack.main(root, undefined, function (l) { logs.push(l); }), 0);
  assert.deepEqual(logs, ['✓ dist/pasteshield-browser-' + VERSION + '-chromium.zip', '✓ dist/pasteshield-browser-' + VERSION + '-firefox.zip']);
  var first = fs.readFileSync(path.join(root, 'dist', 'pasteshield-browser-' + VERSION + '-firefox.zip'));
  var again = pack.build(root, path.join(root, 'dist'));
  assert.ok(first.equals(fs.readFileSync(again.results[1].zip)), 'a rebuild is byte-identical');

  var chromium = JSON.parse(fs.readFileSync(path.join(again.results[0].dir, 'manifest.json'), 'utf8'));
  assert.equal(chromium.version, VERSION);
  assert.equal(chromium.background.service_worker, 'background.js');
  assert.deepEqual(chromium.permissions, ['storage', 'scripting', 'activeTab'], 'activeTab: the popup reads the current tab (#120)');
  assert.equal(chromium.action.default_popup, 'popup.html');
  assert.deepEqual(chromium.host_permissions, pack.HOST_PERMISSIONS);
  assert.deepEqual(chromium.optional_host_permissions, pack.OPTIONAL_HOST_PERMISSIONS, 'own AI sites are asked for one by one (#89)');
  var firefox = JSON.parse(fs.readFileSync(path.join(again.results[1].dir, 'manifest.json'), 'utf8'));
  assert.deepEqual(firefox.background, { scripts: ['custom-sites.js', 'background.js'] });
  assert.equal(firefox.minimum_chrome_version, undefined);
  assert.equal(firefox.browser_specific_settings.gecko.id, pack.GECKO_ID);
  // #107: the store name carries one search brand; AMO's 45-character cap keeps Firefox on the short name
  var chromium = JSON.parse(fs.readFileSync(path.join(again.results[0].dir, 'manifest.json'), 'utf8'));
  var english = JSON.parse(fs.readFileSync(path.join(again.results[0].dir, '_locales', 'en', 'messages.json'), 'utf8'));
  for (var shown of [chromium, firefox]) {
    ['name', 'description'].forEach(function (field) { // as the English store page shows it
      shown[field] = pack.resolveText(shown[field], { extName: english.extName.message, extNameFirefox: english.extNameFirefox.message, extDescription: english.extDescription.message });
    });
  }
  assert.equal(chromium.name, 'PasteShield: Mask & Redact API Keys, Secrets & PII in ChatGPT & AI Chats');
  assert.equal(firefox.name, 'PasteShield: Mask API Keys & PII in AI Chats');
  // #109: Chromium reads an administrator's policy through the schema; Firefox through policies.json
  assert.equal(chromium.storage.managed_schema, 'managed_schema.json');
  assert.equal(firefox.storage, undefined);
  var schema = JSON.parse(fs.readFileSync(path.join(again.results[0].dir, 'managed_schema.json'), 'utf8'));
  assert.deepEqual(Object.keys(schema.properties).sort(), require('../browser-extension/src/settings.js').MANAGED_KEYS.slice().sort());
  assert.equal(fs.existsSync(path.join(again.results[1].dir, 'managed_schema.json')), true);
  assert.ok(firefox.name.length <= 45);
  // #130: PII searches find us too; every store's name carries both terms and the summary says PII
  for (var m of [chromium, firefox]) {
    assert.match(m.name, /API Keys/);
    assert.match(m.name, /\bPII\b/);
    assert.match(m.description, /\bPII\b/);
    assert.ok(m.description.length <= 132, m.description);
  }
  // #197: rivals rank for "redact"; AMO's cap leaves no room for it
  assert.match(chromium.name, /\bRedact\b/);
  assert.ok(chromium.name.length <= 75);
  assert.equal(fs.readFileSync(path.join(again.results[0].dir, 'sanitizer-core.js'), 'utf8'),
    fs.readFileSync(path.join(ROOT, 'sanitizer-core.js'), 'utf8'), 'the shared engine ships unchanged');

  var unzip = cp.spawnSync('unzip', ['-t', again.results[0].zip], { encoding: 'utf8' });
  assert.equal(unzip.status, 0, unzip.stdout + unzip.stderr);
  assert.match(unzip.stdout, /testing: icons\/icon-128\.png\s+OK/);
  assert.match(unzip.stdout, /No errors detected/);
});

test('pack-browser: the audit names every problem that stops a release', async function () {
  var pack = await load();
  var bad = {
    manifest_version: 2,
    version: '0.0.1',
    name: 'x'.repeat(46),
    description: 'Masks keys in ChatGPT and Claude ' + 'y'.repeat(110),
    permissions: ['storage', 'tabs'],
    host_permissions: ['<all_urls>'],
    optional_host_permissions: ['ftp://*/*'],
    content_scripts: [{ matches: ['https://evil.example/*'] }, { matches: [], js: ['sanitizer-core.js', 'page-clipboard.js'], world: 'MAIN' }],
    background: { service_worker: 'background.js' }
  };
  var files = new Map([
    ['a.js', Buffer.from('el.innerHTML = x; el.outerHTML = y; el.insertAdjacentHTML(); document.write(1); eval(1); new Function(1); s.src = "https://cdn.example/lib.js";')],
    ['page.html', Buffer.from('<script>alert(1)</script>')],
    ['ok.html', Buffer.from('<script src="options.js"></script>')],
    ['remote.html', Buffer.from('<script src="https://cdn.example/x.js"></script>')],
    ['icon.png', Buffer.from([0x89])]
  ]);
  var problems = pack.audit(bad, 'firefox', files, VERSION);
  [
    'manifest_version must be 3', 'version 0.0.1 differs', 'name is 46 characters (max 45)', 'description is', 'name 2 brands (max 1',
    'broad host access', 'unexpected permission tabs', 'unexpected host permission <all_urls>',
    'unexpected optional host permission ftp://*/*', 'missing custom-sites.js', 'unexpected content script match https://evil.example/*',
    'missing background.js', 'only page-clipboard.js may run in the page world', 'default_locale and its _locales messages.json required', 'a.js uses innerHTML', 'a.js uses outerHTML assignment', 'a.js uses insertAdjacentHTML',
    'a.js uses document.write', 'a.js uses eval', 'a.js uses new Function', 'a.js uses remote script URL',
    'page.html has an inline or remote script', 'remote.html has an inline or remote script', 'gecko id missing',
    'strict_min_version must be 140.0', 'data_collection_permissions.required must be ["none"]', 'background must use scripts'
  ].forEach(function (want) {
    assert.ok(problems.some(function (p) { return p.startsWith('firefox: ') && p.includes(want); }), want + '\n' + problems.join('\n'));
  });
  assert.equal(problems.some(function (p) { return p.includes('ok.html'); }), false);
  assert.equal(pack.audit(Object.assign({}, bad, { name: 'x'.repeat(46) }), 'chromium', new Map(), VERSION)
    .some(function (p) { return p.includes('name is'); }), false, 'Chromium allows 75 characters');

  var wrongGecko = pack.audit({ manifest_version: 3, version: VERSION, name: 'n', description: 'd', default_locale: 'en', content_scripts: [], background: { scripts: ['b.js'] },
    browser_specific_settings: { gecko: { id: 'x', strict_min_version: '140.0', data_collection_permissions: { required: ['websiteContent'] } } } },
  'firefox', new Map([['b.js', Buffer.from('')], ['custom-sites.js', Buffer.from('')], ['_locales/en/messages.json', Buffer.from('{}')]]), VERSION);
  assert.deepEqual(wrongGecko, ['firefox: data_collection_permissions.required must be ["none"]']);
  assert.deepEqual(pack.audit({ manifest_version: 3, version: VERSION, name: 'n', description: 'd', content_scripts: [], background: { scripts: [] },
    browser_specific_settings: {} }, 'firefox', new Map(), VERSION).length, 5);
});

test('pack-browser: referenced files and a failing build', async function () {
  var pack = await load();
  assert.deepEqual(pack.referencedFiles({ content_scripts: [{ matches: [] }], background: {} }), []);
  assert.deepEqual(pack.referencedFiles({
    icons: { 16: 'i.png' }, action: { default_icon: { 16: 'i.png', 32: 'j.png' } },
    content_scripts: [{ js: ['a.js'] }], background: { scripts: ['b.js'] }, options_ui: { page: 'o.html' },
    storage: { managed_schema: 's.json' }
  }).sort(), ['a.js', 'b.js', 'i.png', 'j.png', 'o.html', 's.json']);
  assert.deepEqual(pack.referencedFiles({ action: { default_popup: 'p.html' }, content_scripts: [], background: {} }), ['p.html']);

  var root = tempRoot('broken', function (r) {
    fs.writeFileSync(path.join(r, 'browser-extension', 'src', 'extra.js'), 'x.innerHTML = 1;\n');
  });
  var logs = [];
  assert.equal(pack.main(root, path.join(root, 'out'), function (l) { logs.push(l); }), 1);
  assert.deepEqual(logs, ['✗ chromium: extra.js uses innerHTML', '✗ firefox: extra.js uses innerHTML']);
});

test('pack-browser: the privacy policy explains every permission and host the package asks for (#160)', async function () {
  var pack = await load();
  var policy = pack.policyText(ROOT);
  var manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'browser-extension', 'manifest.json'), 'utf8'));
  assert.deepEqual(pack.policyProblems(manifest, 'chromium', policy), []);
  assert.match(policy, /activeTab, to read the current tab's address/);
  assert.equal(pack.policyText(path.join(SCRATCH, 'no-such-root')), '');
  assert.deepEqual(pack.policyProblems(manifest, 'chromium', 'storage only'), [
    'chromium: the privacy policy does not explain scripting', 'chromium: the privacy policy does not explain activeTab',
    'chromium: the privacy policy does not explain https://api.gumroad.com/*', 'chromium: the privacy policy does not explain the AI chat sites',
    'chromium: the privacy policy does not explain https://*/*', 'chromium: the privacy policy does not explain http://*/*'
  ]);
  assert.deepEqual(pack.policyProblems({ host_permissions: ['https://example.com/*'] }, 'firefox', policy), ['firefox: the privacy policy does not explain https://example.com/*']);
  assert.deepEqual(pack.policyProblems({ permissions: ['tabs'] }, 'firefox', policy), ['firefox: the privacy policy does not explain tabs']);

  var root = tempRoot('policy', function (r) {
    var file = path.join(r, 'browser-extension', 'STORE_LISTING.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/activeTab, to read/, 'The toolbar button reads'));
  });
  var logs = [];
  assert.equal(pack.main(root, path.join(root, 'out'), function (l) { logs.push(l); }), 1);
  assert.deepEqual(logs, ['✗ chromium: the privacy policy does not explain activeTab', '✗ firefox: the privacy policy does not explain activeTab']);
});

test('pack-browser: the repository manifest version follows package.json', function () {
  var manifest = require('../browser-extension/manifest.json');
  assert.equal(manifest.version, VERSION);
});

test('pack-browser: every AI chat site the manifest matches, Copilot to Le Chat included, has a Chromium and a Firefox e2e fixture (#70)', async function () {
  var pack = await load();
  var manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'browser-extension/manifest.json'), 'utf8'));
  assert.deepEqual(manifest.content_scripts[0].matches, pack.CHAT_MATCHES);
  ['copilot.microsoft.com', 'copilot.com', 'www.perplexity.ai', 'chat.deepseek.com', 'grok.com', 'chat.mistral.ai'].forEach(function (host) {
    assert.ok(pack.CHAT_MATCHES.includes('https://' + host + '/*'), host);
  });
  var chromiumE2e = fs.readFileSync(path.join(ROOT, 'scripts/e2e-browser.mjs'), 'utf8');
  var firefoxE2e = fs.readFileSync(path.join(ROOT, 'scripts/e2e-firefox.mjs'), 'utf8');
  pack.CHAT_MATCHES.forEach(function (match) {
    var host = new URL(match.replace('/*', '/')).host;
    assert.match(match, /^https:\/\/[a-z.]+\/\*$/, 'one exact https host per match: ' + match);
    assert.ok(chromiumE2e.includes("'https://" + host + '/'), 'Chromium fixture for ' + host);
    assert.ok(chromiumE2e.includes(host.replace(/\./g, '\\.')), 'Chromium route for ' + host);
    assert.ok(firefoxE2e.includes("'" + host + "': ["), 'Firefox fixture for ' + host);
  });
});

test('pack-browser: the own-sites registrations mirror the manifest\'s content scripts (#89)', async function () {
  var pack = await load();
  var Sites = require('../browser-extension/src/custom-sites.js');
  var manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'browser-extension/manifest.json'), 'utf8'));
  assert.deepEqual(Sites.BUILT_IN_HOSTS.map(function (h) { return 'https://' + h + '/*'; }), pack.CHAT_MATCHES);
  var regs = Sites.scriptsFor(['https://ai.example.com/*']);
  manifest.content_scripts.forEach(function (cs, i) {
    assert.deepEqual(regs[i].js, cs.js);
    assert.equal(regs[i].runAt, cs.run_at);
    assert.equal(regs[i].world, cs.world);
  });
  assert.deepEqual(Sites.PAGE_JS, [pack.PAGE_WORLD_JS]);
});

test('pack-browser: a language that lacks a message, breaks a store limit or holds a $ stops the release (#205)', async function () {
  var pack = await load();
  var root = tempRoot('languages');
  var built = pack.packageFiles(root, 'chromium', VERSION);
  assert.deepEqual([...pack.localeTexts(built.files).keys()].sort(), ['de', 'en', 'ja', 'zh_CN']);
  var problems = function (target, edit) {
    var files = new Map(built.files);
    var de = JSON.parse(files.get('_locales/de/messages.json').toString('utf8'));
    edit(de);
    files.set('_locales/de/messages.json', Buffer.from(JSON.stringify(de)));
    return pack.localeProblems(pack.manifestFor(built.manifest, target, VERSION), target, files);
  };
  var cases = [
    [function (de) { delete de.dismiss; }, 'message dismiss is missing'],
    [function (de) { de.dismiss.message = ''; }, 'message dismiss is missing'],
    [function (de) { de.extra = { message: 'x' }; }, 'message extra is not in en'],
    [function (de) { de.popOn.message = 'Geschützt.'; }, 'message popOn has the values none, not {1}'],
    [function (de) { de.dismiss.message = '{1}'; }, 'message dismiss has the values {1}, not none'],
    [function (de) { de.dismiss.message = 'für $name$'; }, 'message dismiss holds a $'],
    [function (de) { de.extName.message = 'x'.repeat(76); }, 'name is 76 characters (max 75)'],
    [function (de) { de.extDescription.message = 'x'.repeat(133); }, 'description is 133 characters (max 132)'],
    [function (de) { de.extDescription.message = 'Claude'; }, 'name and description name 2 brands (max 1, store keyword-spam rule)']
  ];
  assert.deepEqual(problems('chromium', function () {}), []);
  assert.deepEqual(problems('firefox', function () {}), []);
  cases.forEach(function (c) { assert.deepEqual(problems('chromium', c[0]), ['chromium: de: ' + c[1]]); });
  assert.deepEqual(problems('firefox', function (de) { de.extNameFirefox.message = 'x'.repeat(46); }), ['firefox: de: name is 46 characters (max 45)']);
  assert.ok(problems('chromium', function (de) { delete de.extName; }).includes('chromium: de: name or description is empty'));
});
