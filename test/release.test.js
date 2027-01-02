'use strict';

// Release tooling (scripts/release.mjs, issue #4): every version in the repository agrees, a bump moves all
// of them, and the .mcpb bundle is reproducible so its SHA-256 in server.json can be trusted.

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var childProcess = require('node:child_process');

var h = require('./helpers/harness');

var SCRATCH = h.scratchDir('release');
var load = function () { return import('../scripts/release.mjs'); };

/** A copy of every file the release script reads or writes. */
function copyRepo(name) {
  var dir = path.join(SCRATCH, name);
  ['package.json', 'package-lock.json', 'sanitizer-core.js', 'LICENSE', 'README.md', 'server.json', 'bin/pasteshield-cli.js', 'bin/pasteshield-mcp.js', 'bin/editor-recommendation.js', 'bin/git-diff.js',
    'mcpb/manifest.json', 'browser-extension/manifest.json', '.claude-plugin/plugin.json', 'gemini-extension.json', 'plugin.json', '.cursor-plugin/plugin.json',
    'vscode-extension/package.json', 'vscode-extension/CHANGELOG.md'].forEach(function (f) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.copyFileSync(path.join(h.ROOT, f), path.join(dir, f));
  });
  fs.cpSync(path.join(h.ROOT, 'browser-extension'), path.join(dir, 'browser-extension'), { recursive: true });
  return dir;
}

test('every version in the repository agrees with package.json', async function () {
  var r = await load();
  var res = r.checkVersions();
  assert.deepEqual(res.problems, []);
  assert.equal(res.version, require('../package.json').version);
  assert.equal(require('../sanitizer-core').VERSION, res.version);
  assert.equal(require('../vscode-extension/package.json').version, res.version);
  var server = require('../server.json');
  assert.equal(server.packages[0].identifier, r.mcpbUrl(res.version));
  assert.ok(r.findVersions().length >= r.VERSION_SITES.length);
});

test('a tag that disagrees with the repository fails the check', async function () {
  var r = await load();
  var version = require('../package.json').version;
  assert.deepEqual(r.checkVersions(h.ROOT, 'v' + version).problems, []);
  var res = r.checkVersions(h.ROOT, 'v9.9.9');
  assert.ok(res.problems.length >= r.VERSION_SITES.length);
  assert.match(res.problems[0], /expected 9\.9\.9/);
  assert.match(r.checkVersions(h.ROOT, 'release-1').problems[0], /is not v<major>/);
});

test('a missing or stale version site is reported', async function () {
  var r = await load();
  var dir = copyRepo('stale');
  fs.writeFileSync(path.join(dir, 'mcpb/manifest.json'), '{}\n');
  var readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  fs.writeFileSync(path.join(dir, 'README.md'), readme.replace(/v(\d+\.\d+\.\d+)_Live/, 'v0.0.1_Live'));
  var problems = r.checkVersions(dir).problems;
  assert.equal(problems.length, 2);
  assert.match(problems[0], /README\.md: 0\.0\.1/);
  assert.match(problems[1], /mcpb\/manifest\.json: no version found/);
});

test('download links name their tag, so they keep working after the next release (#31)', async function () {
  var r = await load();
  var version = require('../package.json').version;
  var files = Array.from(new Set(r.VERSION_SITES.map(function (s) { return s.file; })));
  files.forEach(function (file) {
    assert.doesNotMatch(fs.readFileSync(path.join(h.ROOT, file), 'utf8'), /releases\/latest\/download\/[^\s)'"]*\d+\.\d+\.\d+/, file);
  });
  var url = r.REPO_URL + '/releases/download/v' + version + '/' + r.vsixName(version);
  assert.equal(fs.readFileSync(path.join(h.ROOT, 'README.md'), 'utf8').split(url).length, 2);
});

test('bump writes the new version everywhere and adds one CHANGELOG stub', async function () {
  var r = await load();
  var dir = copyRepo('bump');
  assert.deepEqual(r.bumpVersion('7.8.9', dir, '2030-01-02').problems, []);
  var changelog = fs.readFileSync(path.join(dir, 'vscode-extension/CHANGELOG.md'), 'utf8');
  assert.match(changelog, /## \[7\.8\.9\] - 2030-01-02\n\n### Fixed\n- TODO/);
  var server = JSON.parse(fs.readFileSync(path.join(dir, 'server.json'), 'utf8'));
  assert.equal(server.version, '7.8.9');
  assert.equal(server.packages[0].fileSha256, r.sha256(r.buildMcpb(dir, '7.8.9')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'mcpb/manifest.json'), 'utf8')).version, '7.8.9');
  ['.claude-plugin/plugin.json', 'gemini-extension.json', 'plugin.json', '.cursor-plugin/plugin.json'].forEach(function (f) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).version, '7.8.9', f);
  });
  var lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
  assert.deepEqual([lock.version, lock.packages[''].version], ['7.8.9', '7.8.9']);
  assert.notEqual(lock.packages['node_modules/happy-dom'].version, '7.8.9');

  r.bumpVersion('7.8.9', dir, '2030-01-03');
  assert.equal(fs.readFileSync(path.join(dir, 'vscode-extension/CHANGELOG.md'), 'utf8'), changelog);
  assert.match(r.releaseNotes('7.8.9', dir), /^### Fixed\n- TODO/);
  assert.throws(function () { r.bumpVersion('next', dir); }, /not a version/);
  assert.throws(function () { r.releaseNotes('0.0.0', dir); }, /no entry for 0\.0\.0/);
});

test('the .mcpb is a reproducible zip that unzip can read', async function () {
  var r = await load();
  var a = r.buildMcpb();
  assert.equal(r.sha256(a), r.sha256(r.buildMcpb()));
  assert.equal(r.crc32(Buffer.from('123456789')), 0xcbf43926);
  var file = path.join(SCRATCH, 'bundle.mcpb');
  fs.writeFileSync(file, a);
  var list = childProcess.spawnSync('unzip', ['-Z1', file], { encoding: 'utf8' });
  if (list.error) return; // no unzip on this machine; the CI runner has one
  assert.equal(list.status, 0, list.stderr);
  assert.deepEqual(list.stdout.trim().split('\n'), ['manifest.json'].concat(r.MCPB_FILES));
  var manifest = childProcess.spawnSync('unzip', ['-p', file, 'manifest.json'], { encoding: 'utf8' });
  assert.equal(JSON.parse(manifest.stdout).server.entry_point, 'bin/pasteshield-mcp.js');
});

test('an npm package listed in server.json follows the release version, wherever the .mcpb entry sits (#12)', async function () {
  var r = await load();
  var dir = copyRepo('npm-entry');
  var file = path.join(dir, 'server.json');
  var server = JSON.parse(fs.readFileSync(file, 'utf8'));
  var npm = server.packages.find(function (p) { return p.registryType === 'npm'; });
  npm.version = '0.0.1';
  server.packages = [npm].concat(server.packages.filter(function (p) { return p !== npm; }));
  fs.writeFileSync(file, JSON.stringify(server, null, 2) + '\n');
  assert.deepEqual(r.bumpVersion('7.8.9', dir, '2030-01-02').problems, []);
  server = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(server.packages.map(function (p) { return p.registryType; }), ['npm', 'mcpb']);
  assert.equal(server.packages[0].version, '7.8.9');
  assert.equal(server.packages[0].identifier, 'pasteshield');
  assert.equal(server.packages[1].identifier, r.mcpbUrl('7.8.9'));
  assert.equal(server.packages[1].fileSha256, r.sha256(r.buildMcpb(dir, '7.8.9')));
});

test('build writes the bundle, server.json and release notes, and packages the extension with the real core', async function () {
  var r = await load();
  var dir = copyRepo('build');
  r.VSIX_FILES.forEach(function (f) {
    fs.mkdirSync(path.dirname(path.join(dir, 'vscode-extension', f)), { recursive: true });
    fs.copyFileSync(path.join(h.ROOT, 'vscode-extension', f), path.join(dir, 'vscode-extension', f));
  });
  var version = require('../package.json').version;
  var res = r.build({ root: dir, tag: 'v' + version, vsix: false });
  var server = JSON.parse(fs.readFileSync(path.join(res.dist, 'server.json'), 'utf8'));
  assert.equal(server.packages[0].fileSha256, res.mcpbSha256);
  assert.equal(server.packages[0].identifier, r.mcpbUrl(version));
  assert.equal(fs.readFileSync(path.join(res.dist, 'release-notes.md'), 'utf8'), r.releaseNotes(version, dir));
  assert.throws(function () { r.build({ root: dir, tag: 'v0.0.1', vsix: false }); }, /versions disagree/);

  var seen;
  var out = r.buildVsix(dir, version, res.dist, function (cmd, args, opts) {
    var files = fs.readdirSync(opts.cwd, { recursive: true }).filter(function (f) { return fs.statSync(path.join(opts.cwd, f)).isFile(); });
    seen = { cmd: cmd, args: args, files: files.sort() };
    assert.equal(fs.readFileSync(path.join(opts.cwd, 'sanitizer-core.js'), 'utf8'), fs.readFileSync(path.join(dir, 'sanitizer-core.js'), 'utf8'));
    // the packaged extension has no ../bin, so it gets the helper itself, not the repository's shim (#146)
    var staged = path.join(opts.cwd, 'editor-recommendation.js');
    assert.equal(fs.readFileSync(staged, 'utf8'), fs.readFileSync(path.join(dir, 'bin', 'editor-recommendation.js'), 'utf8'));
    assert.equal(typeof require(staged).recommend, 'function');
    assert.equal(typeof require(path.join(opts.cwd, 'git-diff.js')).readGitDiff, 'function');
    return { status: 0 };
  });
  assert.equal(out, path.join(res.dist, r.vsixName(version)));
  assert.deepEqual(seen.args.slice(0, 4), ['-y', r.VSCE, 'package', '--no-dependencies']);
  assert.deepEqual(seen.files, r.VSIX_FILES.concat('sanitizer-core.js', 'editor-recommendation.js', 'git-diff.js').sort());
  assert.throws(function () { r.buildVsix(dir, version, res.dist, function () { return { status: 1 }; }); }, /vsce package failed/);
});

test('build attaches the audited Chromium store package under a version-free name, and the release ships it (#98)', async function () {
  var r = await load();
  var pack = await import('../scripts/pack-browser.mjs');
  var dir = copyRepo('browser-zip');
  var version = require('../package.json').version;
  var res = r.build({ root: dir, tag: 'v' + version, vsix: false });
  var bytes = fs.readFileSync(path.join(res.dist, r.BROWSER_ZIP));
  assert.ok(bytes.equals(pack.zipFiles(pack.packageFiles(dir, 'chromium', version).files)), 'the zip the stores get');
  assert.ok(bytes.equals(fs.readFileSync(path.join(res.dist, 'pasteshield-browser-' + version + '-chromium.zip'))), 'release:stores still finds its zips');

  var content = path.join(dir, 'browser-extension/src/content.js');
  fs.appendFileSync(content, '\ndocument.body.innerHTML = "";\n');
  assert.throws(function () { r.build({ root: dir, tag: 'v' + version, vsix: false }); }, /browser extension audit failed:\n {2}.*innerHTML/);

  var wf = fs.readFileSync(path.join(h.ROOT, '.github/workflows/publish-extensions.yml'), 'utf8');
  var create = wf.slice(wf.indexOf('gh release create'), wf.indexOf('--title'));
  assert.ok(create.includes('"dist/' + r.BROWSER_ZIP + '"'), 'gh release create attaches ' + r.BROWSER_ZIP);
  assert.equal(r.BROWSER_ZIP_URL, 'https://github.com/963239327/pasteshield-secret-sanitizer/releases/latest/download/' + r.BROWSER_ZIP);
  assert.ok(fs.readFileSync(path.join(h.ROOT, 'README.md'), 'utf8').includes('(' + r.BROWSER_ZIP_URL + ')'), 'README links the latest zip');
});

test('the command line: check passes, a bad command prints usage', async function () {
  var script = path.join(h.ROOT, 'scripts/release.mjs');
  var ok = childProcess.spawnSync(process.execPath, [script, 'check'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  var bad = childProcess.spawnSync(process.execPath, [script, 'check', '--tag', 'v0.0.1'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /versions disagree/);
  var usage = childProcess.spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /usage:/);
});

test('the npm package ships only the CLI, the agent hooks, the OpenCode plugin, the MCP server and the core (#12, #64, #94)', function () {
  var res = childProcess.spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: h.ROOT, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  var pack = JSON.parse(res.stdout)[0];
  assert.equal(pack.name, 'pasteshield');
  assert.deepEqual(pack.files.map(function (f) { return f.path; }).sort(),
    ['LICENSE', 'README.md', 'bin/editor-recommendation.js', 'bin/git-diff.js', 'bin/pasteshield-cli.js', 'bin/pasteshield-hook.js', 'bin/pasteshield-mcp.js', 'bin/pasteshield-opencode.js', 'package.json', 'sanitizer-core.js']);
});

test('the README one-click MCP install links run the same command as its JSON block (#42)', function () {
  var readme = fs.readFileSync(path.join(h.ROOT, 'README.md'), 'utf8');
  var section = readme.split('### Local MCP Server')[1].split('\n### ')[0];
  var block = JSON.parse(section.match(/```json\n([\s\S]*?)```/)[1]).mcpServers.pasteshield;
  var link = function (label) { return new URL(section.match(new RegExp('\\[' + label + '\\]\\(([^)]+)\\)'))[1]); };

  var vscode = decodeURIComponent(link('VS Code').searchParams.get('url'));
  assert.ok(vscode.startsWith('vscode:mcp/install?'));
  assert.deepEqual(JSON.parse(decodeURIComponent(vscode.slice('vscode:mcp/install?'.length))),
    { name: 'pasteshield', command: block.command, args: block.args });

  var npm = JSON.parse(fs.readFileSync(path.join(h.ROOT, 'server.json'), 'utf8')).packages
    .find(function (p) { return p.registryType === 'npm'; });
  assert.deepEqual(block, { command: 'npx',
    args: ['-y', npm.identifier].concat(npm.packageArguments.map(function (a) { return a.value; })) }, 'README runs the npm package server.json lists (#12)');

  var cursor = link('Cursor');
  assert.equal(cursor.origin + cursor.pathname, 'https://cursor.com/install-mcp');
  assert.equal(cursor.searchParams.get('name'), 'pasteshield');
  assert.deepEqual(JSON.parse(Buffer.from(cursor.searchParams.get('config'), 'base64').toString('utf8')), block);

  assert.equal(link('Claude Desktop \\(`\\.mcpb`\\)').href,
    'https://github.com/963239327/pasteshield-secret-sanitizer/releases/latest/download/pasteshield-secret-sanitizer.mcpb');
});

test('every in-page README link goes to one of its headings (#180)', function () {
  var readme = fs.readFileSync(path.join(h.ROOT, 'README.md'), 'utf8').replace(/^```[\s\S]*?^```/gm, '');
  var anchors = Array.from(readme.matchAll(/^#{1,6} (.+)$/gm), function (m) {
    return m[1].toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
  });
  var links = Array.from(readme.matchAll(/\]\(#([^)]+)\)/g), function (m) { return m[1]; });
  assert.ok(links.length > 0);
  assert.deepEqual(links.filter(function (l) { return !anchors.includes(l); }), []);
});

test('commands name PasteShield once in the Command Palette and in context menus (#143)', function () {
  var commands = require('../vscode-extension/package.json').contributes.commands;
  commands.forEach(function (c) {
    // The palette shows "<category>: <title>"; context menus show the title alone.
    var shown = (c.category ? c.category + ': ' : '') + c.title;
    assert.match(shown, /^PasteShield: (?!PasteShield)/, c.command + ': ' + shown);
    assert.match(c.title, /^PasteShield: /, c.command + ' menu title');
  });
});

test('the Get Started walkthrough runs only declared commands and ships its media in the VSIX (#41)', async function () {
  var r = await load();
  var manifest = require('../vscode-extension/package.json');
  var declared = manifest.contributes.commands.map(function (c) { return c.command; });
  var builtIn = ['workbench.action.chat.open'];
  var steps = manifest.contributes.walkthroughs[0].steps;
  assert.equal(steps.length, 7);
  steps.forEach(function (step) {
    var used = step.completionEvents.map(function (e) { return e.replace(/^onCommand:/, ''); })
      .concat((step.description.match(/\(command:([\w.]+)/g) || []).map(function (m) { return m.slice('(command:'.length); }));
    used.forEach(function (id) {
      assert.ok(declared.indexOf(id) !== -1 || (builtIn.indexOf(id) !== -1 && step.when === 'pasteshield.chatParticipant'), step.id + ': ' + id);
    });
    assert.ok(step.description.indexOf('(command:') !== -1, step.id + ' has a button');
    assert.ok(r.VSIX_FILES.indexOf(step.media.markdown) !== -1, step.media.markdown);
    assert.ok(fs.existsSync(path.join(h.ROOT, 'vscode-extension', step.media.markdown)), step.media.markdown);
  });
});

test('every workflow job that runs the unit gate installs the dev dependencies first (v1.2.14 publish failed without happy-dom)', function () {
  var dir = path.join(__dirname, '..', '.github', 'workflows');
  var gates = 0;
  fs.readdirSync(dir).filter(function (f) { return /\.ya?ml$/.test(f); }).forEach(function (file) {
    var jobs = fs.readFileSync(path.join(dir, file), 'utf8').split(/\n {2}(?=[\w-]+:\n)/).slice(1);
    jobs.forEach(function (job) {
      var gate = job.indexOf('scripts/unit-coverage.mjs');
      if (gate < 0) return;
      gates++;
      var install = job.search(/run: npm (install|ci)\b/);
      assert.ok(install >= 0 && install < gate, file + ': job ' + job.split(':')[0] + ' runs the unit gate without npm install first');
    });
  });
  assert.ok(gates >= 2, 'found the unit gate in ' + gates + ' job(s)');
});

test('the npm job reads a new version back for at least 600 s before failing the release (#78)', function () {
  var wf = fs.readFileSync(path.join(h.ROOT, '.github/workflows/publish-extensions.yml'), 'utf8');
  var job = wf.split(/\n {2}(?=[\w-]+:\n)/).find(function (j) { return j.indexOf('publish-npm:') === 0; });
  var tries = Number(job.match(/\btries=(\d+)/)[1]);
  var pause = Number(job.match(/\bpause=(\d+)/)[1]);
  assert.ok(tries * pause >= 600, 'read-back window ' + tries * pause + ' s');
  assert.match(job, /for i in \$\(seq "\$tries"\)/);
  assert.match(job, /sleep "\$pause"/);
  assert.match(job, /\$\(\(tries \* pause\)\) s after publishing\."; exit 1; \}/);
});

test('the Gumroad Pro page copy sells the licence for every surface, the browser extension included (#71)', function () {
  var page = JSON.parse(fs.readFileSync(path.join(h.ROOT, 'docs/gumroad-pro.json'), 'utf8'));
  ['name', 'custom_summary', 'description'].forEach(function (field) {
    assert.match(page[field], /browser/i, field + ' must mention the browser extension');
  });
  ['VS Code', 'Cursor', 'CLI', 'MCP'].forEach(function (surface) { assert.ok(page.description.includes(surface), surface); });
  assert.match(page.description, /your own AI chat sites/, 'the browser Pro paragraph names own AI sites (#89)');
  var edge = fs.readFileSync(path.join(h.ROOT, 'README.md'), 'utf8').match(/https:\/\/microsoftedge\.microsoft\.com\/addons\/detail\/\w+/)[0];
  assert.ok(page.description.includes(edge), 'links the Edge listing the README links');
  var options = fs.readFileSync(path.join(h.ROOT, 'browser-extension/src/options.html'), 'utf8');
  assert.match(options, /stardustdemo\.gumroad\.com\/l\/pasteshield-pro\?/, 'the extension\'s Get Pro link lands on this page');
});
