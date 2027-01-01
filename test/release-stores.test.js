'use strict';

// scripts/release-stores.mjs (#65): the browser extension's store uploads, against fake stores and credentials.

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');

var h = require('./helpers/harness');

var ROOT = path.join(__dirname, '..');
var SCRATCH = h.scratchDir('release-stores');
var VERSION = require('../package.json').version;
var AMO = 'https://addons.mozilla.org/api/v5';
var AMO_ADDON = AMO + '/addons/addon/' + encodeURIComponent('pasteshield@craftleaf-studio');
var EDGE = 'https://api.addons.microsoftedge.microsoft.com/v1/products/0c6160c1-28b2-4875-bcbf-1e82cf383850/submissions';
var CWS = 'https://chromewebstore.googleapis.com';
var ITEM = 'publishers/pub-1/items/ijnbemfmajeojenchanlfcjkgoaidnde';

function load() { return import('../scripts/release-stores.mjs'); }

var n = 0;
/** A checkout with built zips; `sent` replaces what each listed store last received. */
async function setup(sent) {
  var root = path.join(SCRATCH, 'r' + (n++));
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  fs.cpSync(path.join(ROOT, 'browser-extension'), path.join(root, 'browser-extension'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'sanitizer-core.js'), path.join(root, 'sanitizer-core.js'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(root, 'package.json'));
  (await import('../scripts/pack-browser.mjs')).build(root, path.join(root, 'dist'));
  var file = path.join(root, 'browser-extension', 'stores.json');
  var record = JSON.parse(fs.readFileSync(file, 'utf8'));
  Object.keys(sent || {}).forEach(function (id) { record[id].sent = sent[id]; });
  fs.writeFileSync(file, JSON.stringify(record));
  return root;
}

function record(root) { return JSON.parse(fs.readFileSync(path.join(root, 'browser-extension', 'stores.json'), 'utf8')); }

var CREDS_VALUES = { amo: { amo_jwt_issuer: 'i' }, edge: { edge_client_id: 'c' }, cws: { cws_publisher_id: 'pub-1' } };
function fakeCreds(missing) {
  return {
    paths: function () { return { tokens: '/nowhere' }; },
    readTokens: function () { return {}; },
    credentialById: function (id) { return { id: id }; },
    valuesOf: function (cred) { return CREDS_VALUES[cred.id]; },
    isSetUp: function (cred) { return !(missing || []).includes(cred.id); },
    amoAuthorization: function () { return 'JWT t'; },
    edgeHeaders: function () { return { Authorization: 'ApiKey k' }; },
    cwsAccessToken: async function () { return 'tok'; }
  };
}

/** A store double: `routes` maps "METHOD url" to the answers it gives in turn ([status, body, location]). */
function fakeFetch(routes) {
  var calls = [];
  var bodies = [];
  var fn = async function (url, init) {
    var key = ((init && init.method) || 'GET') + ' ' + url;
    calls.push(key);
    bodies.push(init && init.body);
    var queue = routes[key];
    if (!queue || !queue.length) throw new Error('unexpected ' + key);
    var a = queue.length > 1 ? queue.shift() : queue[0];
    var body = typeof a[1] === 'string' ? a[1] : JSON.stringify(a[1]);
    return new Response(body, { status: a[0], headers: a[2] ? { location: a[2] } : {} });
  };
  fn.calls = calls;
  fn.bodies = bodies;
  return fn;
}

function amoRoutes(over) {
  return Object.assign({
    ['POST ' + AMO + '/addons/upload/']: [[201, { uuid: 'u1' }]],
    ['GET ' + AMO + '/addons/upload/u1/']: [[200, { processed: false }], [200, { processed: true, valid: true }]],
    ['POST ' + AMO_ADDON + '/versions/']: [[201, {}]],
    ['GET ' + AMO_ADDON + '/versions/' + VERSION + '/']: [[200, { version: VERSION, file: { status: 'unreviewed' } }]]
  }, over);
}
function edgeRoutes(over) {
  return Object.assign({
    ['POST ' + EDGE + '/draft/package']: [[202, '', '/x/op1']],
    ['GET ' + EDGE + '/draft/package/operations/op1']: [[202, { status: 'InProgress' }], [200, { status: 'Succeeded' }]],
    ['POST ' + EDGE]: [[202, '', '/x/op2']],
    ['GET ' + EDGE + '/operations/op2']: [[200, { status: 'Succeeded' }]]
  }, over);
}
function cwsRoutes(over) {
  return Object.assign({
    ['POST ' + CWS + '/upload/v2/' + ITEM + ':upload']: [[200, { uploadState: 'IN_PROGRESS' }]],
    ['GET ' + CWS + '/v2/' + ITEM + ':fetchStatus']: [[200, { lastAsyncUploadState: 'IN_PROGRESS' }], [200, { lastAsyncUploadState: 'SUCCEEDED' }],
      [200, { publishedItemRevisionStatus: { distributionChannels: [{ crxVersion: '0.0.1' }] }, submittedItemRevisionStatus: { state: 'PENDING_REVIEW', distributionChannels: [{ crxVersion: VERSION }] } }]],
    ['POST ' + CWS + '/v2/' + ITEM + ':publish']: [[200, {}]]
  }, over);
}

function run(rs, root, argv, fetchImpl, extra) {
  var logs = [];
  return rs.releaseStores(Object.assign({ argv: argv, root: root, creds: fakeCreds(), fetch: fetchImpl, log: function (l) { logs.push(l); }, sleep: async function () {}, pollMs: 0, polls: 3, today: '2026-12-15' }, extra))
    .then(function (r) { r.logs = logs; return r; });
}

// main may change the extension after a send: release-stores (not a test) refuses to resend it under the same version
test('release-stores: an unchanged release sends nothing', async function () {
  var rs = await load();
  var chromium = { version: '0.0.1', sha256: rs.contentHash(ROOT, 'chromium') };
  var root = await setup({ firefox: { version: '0.0.1', sha256: rs.contentHash(ROOT, 'firefox') }, edge: chromium, chrome: chromium });
  var r = await run(rs, root, [], fakeFetch({}), { creds: null });
  assert.deepEqual(r.skipped, ['firefox', 'edge', 'chrome']);
  assert.deepEqual(r.plans, []);
  assert.match(r.logs[0], /firefox: unchanged since 0\.0\.1, skipped/);
});

test('release-stores: the hash ignores the version; notes fill in the version', async function () {
  var rs = await load();
  var root = await setup();
  var before = rs.contentHash(root, 'firefox');
  var pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  pkg.version = '9.9.9';
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg));
  assert.equal(rs.contentHash(root, 'firefox'), before);
  fs.appendFileSync(path.join(root, 'browser-extension', 'src', 'content.js'), '\n');
  assert.notEqual(rs.contentHash(root, 'firefox'), before);
  assert.equal(rs.notesFor('<!-- a -->\n tag v{version} \n<!-- /a -->', 'a', '1.0.0'), 'tag v1.0.0');
  assert.throws(function () { rs.notesFor('', 'a', '1'); }, /has no <!-- a --> block/);
  var listing = fs.readFileSync(path.join(ROOT, 'browser-extension', 'STORE_LISTING.md'), 'utf8');
  assert.match(rs.notesFor(listing, 'amo-reviewer-notes', VERSION), new RegExp('tag v' + VERSION.replace(/\./g, '\\.')));
  // Chrome Web Store privacy fields take at most 1000 characters, its test instructions 500 (#99)
  ['cws-edge-single-purpose', 'cws-edge-storage-justification', 'cws-edge-activetab-justification', 'cws-edge-scripting-justification', 'cws-edge-host-justification'].forEach(function (k) {
    assert.ok(rs.notesFor(listing, k, VERSION).length <= 1000, k);
  });
  assert.ok(rs.notesFor(listing.replace('cws-test-instructions (500 characters max)', 'cws-test-instructions'), 'cws-test-instructions', VERSION).length <= 500);
});

test('release-stores: reviewer texts name every manifest permission, the install-time injection and the popup\'s Protect this site (#124, #127)', async function () {
  var rs = await load();
  var listing = fs.readFileSync(path.join(ROOT, 'browser-extension', 'STORE_LISTING.md'), 'utf8');
  var manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'browser-extension', 'manifest.json'), 'utf8'));
  var background = fs.readFileSync(path.join(ROOT, 'browser-extension', 'src', 'background.js'), 'utf8');
  assert.match(background, /scripting\.executeScript/);
  ['amo-reviewer-notes', 'edge-certification-notes'].forEach(function (k) {
    var text = rs.notesFor(listing, k, VERSION);
    manifest.permissions.forEach(function (p) { assert.match(text, new RegExp('\\b' + p + '\\b'), k + ': ' + p); });
    assert.match(text, /api\.gumroad\.com for the licence check/, k);
    assert.match(text, /content-script matches and host permissions/, k);
    assert.match(text, /scripting\.executeScript/, k);
    assert.doesNotMatch(text, /nothing is requested at install/, k);
  });
  var scripting = rs.notesFor(listing, 'cws-edge-scripting-justification', VERSION);
  assert.match(scripting, /Every user, once at install: .*scripting\.executeScript/);
  assert.match(scripting, /Pro only: .*scripting\.registerContentScripts/);
  assert.match(rs.notesFor(listing, 'cws-edge-host-justification', VERSION), /host permissions, used once at install/);
  // #127: the popup asks for a site and the worker injects into its open tabs, so every text that names them says so
  var popup = fs.readFileSync(path.join(ROOT, 'browser-extension', 'src', 'popup.js'), 'utf8');
  assert.match(popup, /permissions\.request/);
  assert.match(background.slice(background.indexOf('function addPendingSite')), /inject\(/);
  ['amo-reviewer-notes', 'edge-certification-notes', 'cws-edge-scripting-justification', 'cws-edge-host-justification'].forEach(function (k) {
    var text = rs.notesFor(listing, k, VERSION);
    assert.match(text, /Protect this site in the toolbar popup/, k);
    assert.match(text, /After Protect this site .*scripting\.executeScript|after the popup click also injected into its open tabs/, k);
    assert.doesNotMatch(text, /Nothing else is injected/, k);
  });
});

test('release-stores: the storage reason, single purpose and privacy policy disclose the stored names list (#129)', async function () {
  var rs = await load();
  var listing = fs.readFileSync(path.join(ROOT, 'browser-extension', 'STORE_LISTING.md'), 'utf8');
  var options = fs.readFileSync(path.join(ROOT, 'browser-extension', 'src', 'options.js'), 'utf8');
  assert.match(options, /out\.namesToMask = /);
  assert.match(rs.notesFor(listing, 'cws-edge-storage-justification', VERSION), /names the user lists to mask/);
  assert.match(rs.notesFor(listing, 'cws-edge-single-purpose', VERSION), /personal data \(.*names the user lists\)/);
  var policy = rs.notesFor(listing, 'amo-privacy-policy', VERSION);
  assert.match(policy, /What is stored: .*the names you list to mask/);
  assert.match(policy, /What is stored: .*the AI sites you add yourself/);
});

test('release-stores: refuses unknown stores, missing or stale zips and a changed package under a sent version', async function () {
  var rs = await load();
  var root = await setup({ firefox: null });
  await assert.rejects(run(rs, root, ['--store=safari'], fakeFetch({})), /Unknown store "safari"/);
  fs.appendFileSync(path.join(root, 'browser-extension', 'src', 'content.js'), '\n');
  await assert.rejects(run(rs, root, ['--store=firefox'], fakeFetch({})), /stale: run npm run pack:browser/);
  fs.rmSync(path.join(root, 'dist'), { recursive: true });
  await assert.rejects(run(rs, root, ['--store=edge'], fakeFetch({})), /missing or stale/);
  var same = await setup({ edge: { version: VERSION, sha256: 'other' } });
  await assert.rejects(run(rs, same, ['--store=edge'], fakeFetch({})), /edge already has .* bump the version first/);
});

test('release-stores: missing credentials stop before anything is sent; a dry run only plans', async function () {
  var rs = await load();
  var root = await setup({ firefox: null, chrome: null, edge: { version: '0.0.1', sha256: rs.contentHash(ROOT, 'chromium') } });
  var f = fakeFetch({});
  var r = await run(rs, root, [], f, { creds: fakeCreds(['cws']) });
  assert.deepEqual(r.missing, ['cws']);
  assert.match(r.logs.pop(), /creds:setup cws/);
  r = await run(rs, root, ['--dry-run'], f);
  assert.deepEqual(r.skipped, ['edge']);
  assert.equal(r.plans.length, 2);
  assert.match(r.plans[0], /^firefox: send pasteshield-browser-.*-firefox\.zip \(\d+ bytes\) as .* with \d+ characters of reviewer notes$/);
  assert.match(r.plans[1], /^chrome: send .*-chromium\.zip \(\d+ bytes\) as [\d.]+$/);
  assert.deepEqual(f.calls, []);
});

test('release-stores: sends to every store, records each and reads each back', async function () {
  var rs = await load();
  var root = await setup({ firefox: null, edge: null, chrome: { version: '0.0.1', sha256: 'old' } });
  var f = fakeFetch(Object.assign(amoRoutes(), edgeRoutes(), cwsRoutes()));
  var r = await run(rs, root, ['--store=chrome,edge', '--store=firefox'], f, { sleep: undefined });
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.done, ['Firefox Add-ons: ' + VERSION + ' unreviewed', 'Edge Add-ons: ' + VERSION + ' submitted for certification', 'Chrome Web Store: ' + VERSION + ' PENDING_REVIEW']);
  var rec = record(root);
  ['firefox', 'edge', 'chrome'].forEach(function (id) {
    assert.deepEqual(rec[id].sent, { version: VERSION, sha256: rs.contentHash(root, id === 'firefox' ? 'firefox' : 'chromium'), date: '2026-12-15' });
  });
  // --force sends an unchanged package again; an upload that is done at once skips the status poll
  var again = fakeFetch(cwsRoutes({
    ['POST ' + CWS + '/upload/v2/' + ITEM + ':upload']: [[200, { uploadState: 'SUCCEEDED' }]],
    ['GET ' + CWS + '/v2/' + ITEM + ':fetchStatus']: [[200, { publishedItemRevisionStatus: { state: 'PUBLISHED', distributionChannels: [{ crxVersion: VERSION }] } }]]
  }));
  rec.chrome.sent.version = '0.0.1';
  fs.writeFileSync(path.join(root, 'browser-extension', 'stores.json'), JSON.stringify(rec));
  r = await run(rs, root, ['--store=chrome', '--force'], again);
  assert.deepEqual(r.done, ['Chrome Web Store: ' + VERSION + ' PUBLISHED']);
});

test('release-stores: a store that refuses is reported and the others still go', async function () {
  var rs = await load();
  var cases = [
    ['firefox', amoRoutes({ ['POST ' + AMO + '/addons/upload/']: [[400, 'not json']] }), /Firefox Add-ons: upload refused \(HTTP 400\) "not json"/],
    ['firefox', amoRoutes({ ['POST ' + AMO + '/addons/upload/']: [[201, {}]] }), /upload refused \(HTTP 201\)/],
    ['firefox', amoRoutes({ ['GET ' + AMO + '/addons/upload/u1/']: [[500, {}]] }), /upload check failed/],
    ['firefox', amoRoutes({ ['GET ' + AMO + '/addons/upload/u1/']: [[200, { processed: true, valid: false, validation: { errors: 1 } }]] }), /validation failed \(HTTP 200\) \{"errors":1\}/],
    ['firefox', amoRoutes({ ['GET ' + AMO + '/addons/upload/u1/']: [[200, { processed: false }]] }), /Firefox Add-ons validation: still in progress after 0 s/],
    ['firefox', amoRoutes({ ['POST ' + AMO_ADDON + '/versions/']: [[409, {}]] }), /new version refused/],
    ['firefox', amoRoutes({ ['GET ' + AMO_ADDON + '/versions/' + VERSION + '/']: [[404, {}]] }), /no version .* after the upload/],
    ['firefox', amoRoutes({ ['GET ' + AMO_ADDON + '/versions/' + VERSION + '/']: [[200, { version: '0.0.1' }]] }), /no version .* after the upload/],
    ['edge', edgeRoutes({ ['POST ' + EDGE + '/draft/package']: [[400, {}]] }), /Edge Add-ons: package upload refused/],
    ['edge', edgeRoutes({ ['POST ' + EDGE + '/draft/package']: [[202, {}]] }), /package upload refused/],
    ['edge', edgeRoutes({ ['GET ' + EDGE + '/draft/package/operations/op1']: [[500, {}]] }), /package upload failed/],
    ['edge', edgeRoutes({ ['GET ' + EDGE + '/operations/op2']: [[200, { status: 'Failed' }]] }), /submission failed/],
    ['chrome', cwsRoutes({ ['POST ' + CWS + '/upload/v2/' + ITEM + ':upload']: [[403, {}]] }), /Chrome Web Store: upload refused/],
    ['chrome', cwsRoutes({ ['POST ' + CWS + '/upload/v2/' + ITEM + ':upload']: [[200, { uploadState: 'FAILED' }]] }), /upload refused/],
    ['chrome', cwsRoutes({ ['GET ' + CWS + '/v2/' + ITEM + ':fetchStatus']: [[500, {}]] }), /upload failed/],
    ['chrome', cwsRoutes({ ['GET ' + CWS + '/v2/' + ITEM + ':fetchStatus']: [[200, { lastAsyncUploadState: 'FAILED' }]] }), /upload failed/],
    ['chrome', cwsRoutes({ ['POST ' + CWS + '/v2/' + ITEM + ':publish']: [[400, {}]] }), /publish refused/],
    ['chrome', cwsRoutes({ ['GET ' + CWS + '/v2/' + ITEM + ':fetchStatus']: [[200, { lastAsyncUploadState: 'SUCCEEDED' }], [200, { submittedItemRevisionStatus: {} }]] }), /no revision .* after publish/]
  ];
  for (var i = 0; i < cases.length; i++) {
    var root = await setup({ firefox: null, edge: null, chrome: null });
    var c = cases[i];
    var others = c[0] === 'firefox' ? edgeRoutes() : amoRoutes();
    var r = await run(rs, root, ['--store=' + c[0] + ',' + (c[0] === 'firefox' ? 'edge' : 'firefox')], fakeFetch(Object.assign({}, others, c[1])));
    assert.equal(r.failed.length, 1, 'case ' + i);
    assert.match(r.failed[0], c[2], 'case ' + i);
    assert.equal(r.done.length, 1, 'case ' + i + ': the other store still went');
    assert.equal(record(root)[c[0]].sent, null, 'case ' + i + ': nothing recorded for the refusing store');
  }
});

test('release-stores --listing: gives the AMO listing its icon, tags and captions, waits until AMO shows them, and a rerun sends nothing (#217)', async function () {
  var rs = await load();
  var listing = fs.readFileSync(path.join(ROOT, 'browser-extension', 'STORE_LISTING.md'), 'utf8');
  var captions = rs.notesFor(listing, 'amo-captions', '').split('\n');
  var argv = ['--store=firefox', '--listing'];
  var ADDON = AMO_ADDON + '/';
  var DEFAULT_ICON = 'https://addons.mozilla.org/static-server/img/addon-icons/default-64.png';
  // AMO may answer the screenshots and tags in any order
  var bare = { tags: [], icon_url: DEFAULT_ICON, previews: [{ id: 12, position: 1, caption: null }, { id: 11, position: 0, caption: null }] };
  var full = {
    tags: ['security', 'chat', 'privacy'], icon_url: 'https://addons.mozilla.org/user-media/addon_icons/1/1-64.png?modified=1',
    previews: [{ id: 12, position: 1, caption: { 'en-US': captions[1] } }, { id: 11, position: 0, caption: { 'en-US': captions[0] } }]
  };
  var waiting = Object.assign({}, full, { icon_url: DEFAULT_ICON });
  var f = fakeFetch({
    ['GET ' + ADDON]: [[200, bare], [200, waiting], [200, full]],
    ['PATCH ' + ADDON]: [[200, {}]],
    ['PATCH ' + AMO_ADDON + '/previews/11/']: [[200, {}]],
    ['PATCH ' + AMO_ADDON + '/previews/12/']: [[200, {}]]
  });
  var before = record(ROOT);
  var r = await run(rs, ROOT, argv, f);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.done, ['Firefox Add-ons listing: tags, icon, captions set']);
  assert.deepEqual(f.calls, ['GET ' + ADDON, 'PATCH ' + ADDON, 'PATCH ' + ADDON, 'PATCH ' + AMO_ADDON + '/previews/11/', 'PATCH ' + AMO_ADDON + '/previews/12/', 'GET ' + ADDON, 'GET ' + ADDON]);
  assert.deepEqual(JSON.parse(f.bodies[1]), { tags: ['chat', 'privacy', 'security'] });
  assert.deepEqual([...f.bodies[2].keys()], ['icon']);
  assert.deepEqual(Buffer.from(await f.bodies[2].get('icon').arrayBuffer()), fs.readFileSync(path.join(ROOT, 'browser-extension', 'src', 'icons', 'icon-128.png')));
  assert.deepEqual(f.bodies.slice(3, 5).map(function (b) { return JSON.parse(b); }), captions.map(function (c) { return { caption: { 'en-US': c } }; }));
  assert.deepEqual(record(ROOT), before);

  var again = fakeFetch({ ['GET ' + ADDON]: [[200, full]] });
  assert.deepEqual((await run(rs, ROOT, argv, again)).done, ['Firefox Add-ons listing: tags, icon and captions unchanged']);
  assert.deepEqual(again.calls, ['GET ' + ADDON]);

  var dry = await run(rs, ROOT, argv.concat('--dry-run'), fakeFetch({}), { creds: null });
  assert.deepEqual(dry.plans, ['firefox listing: set the tags chat, privacy, security, the icon and ' + captions.length + ' captions where they are missing']);
  assert.deepEqual((await run(rs, ROOT, argv, fakeFetch({}), { creds: fakeCreds(['amo']) })).missing, ['amo']);
  await assert.rejects(run(rs, ROOT, ['--listing'], fakeFetch({})), /--listing is for Firefox Add-ons only/);

  var refusals = [
    [{ ['GET ' + ADDON]: [[401, {}]] }, /listing not read \(HTTP 401\)/],
    [{ ['GET ' + ADDON]: [[200, {}]] }, /0 screenshots on the listing, 2 captions/],
    [{ ['GET ' + ADDON]: [[200, bare]], ['PATCH ' + ADDON]: [[400, {}]] }, /tags refused \(HTTP 400\)/],
    [{ ['GET ' + ADDON]: [[200, waiting]], ['PATCH ' + ADDON]: [[200, {}]] }, /tags, icon and captions: still in progress/]
  ];
  for (var c of refusals) assert.match((await run(rs, ROOT, argv, fakeFetch(c[0]))).failed[0], c[1]);
});

test('release-stores: one AMO caption per store screenshot (#217)', async function () {
  var rs = await load();
  var listing = fs.readFileSync(path.join(ROOT, 'browser-extension', 'STORE_LISTING.md'), 'utf8');
  var shots = fs.readdirSync(path.join(ROOT, 'browser-extension', 'store')).filter(function (f) { return /^0\d-.*-1280x800\.png$/.test(f); });
  assert.equal(rs.notesFor(listing, 'amo-captions', '').split('\n').length, shots.length);
});
