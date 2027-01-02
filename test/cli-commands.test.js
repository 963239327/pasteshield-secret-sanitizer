'use strict';

// In-process tests of the CLI commands (bin/pasteshield-cli.js exports them; `main` is exercised end to
// end in cli.test.js). Git, stdin, the clock and the Gumroad API are stubbed.

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var childProcess = require('node:child_process');

var h = require('./helpers/harness');
var F = require('./helpers/fixtures');
var gumroadFake = require('./helpers/fake-gumroad');
var Core = require('../sanitizer-core');
var cli = require('../bin/pasteshield-cli');
var GitDiff = require('../bin/git-diff');

var KEYS = gumroadFake.KEYS;
var SCRATCH = h.scratchDir('cli');
var PRO_URL = 'https://stardustdemo.gumroad.com/l/pasteshield-pro?utm_source=cli&utm_medium=terminal&utm_campaign=pasteshield_cli';

delete process.env.PASTESHIELD_LICENSE; // the developer's own key must never change test results

function tmp(label) {
  return fs.mkdtempSync(path.join(SCRATCH, label + '-'));
}

function args(argv) {
  return cli.parseArgs(argv);
}

function withGit(impl, fn) {
  return h.withReplaced(childProcess, 'execSync', impl, fn);
}

function gitInit(dir) {
  childProcess.execFileSync('git', ['init', '-q', dir]);
}

function withCwd(dir, fn) {
  return h.withReplaced(process, 'cwd', function () { return dir; }, fn);
}

function withGumroad(fn) {
  return h.withFetch(gumroadFake.createFakeGumroad().fetch, fn);
}

test.describe('parseArgs', function () {
  test('defaults', function () {
    assert.deepEqual(cli.parseArgs([]), {
      command: '',
      positionals: [],
      vaultPath: '',
      redactEmails: true,
      redactInternalIps: true,
      entropyDetection: true,
      redactPersonalData: true,
      redactPhones: false,
      companyDomains: [],
      customPatterns: [],
      policyPath: '',
      installHook: false,
      editorRecommendation: true,
      licenseKey: '',
      gitDiff: false,
      json: false,
      quiet: false,
      help: false,
      version: false
    });
  });

  test('reads every flag', function () {
    assert.deepEqual(cli.parseArgs([
      'sanitize', 'in.txt', '--vault', 'v.json', '--no-emails', '--no-ips', '--no-entropy', '--no-personal-data', '--phones', '--domain', 'a.example', '--domain', 'b.example',
      '--pattern', 'T::T\\d', '--policy', 'p.json', '--install-hook', '--license', 'KEY-1', '--git-diff', '--json', '-q', 'extra',
      '--no-editor-recommendation'
    ]), {
      command: 'sanitize',
      positionals: ['in.txt', 'extra'],
      vaultPath: 'v.json',
      redactEmails: false,
      redactInternalIps: false,
      entropyDetection: false,
      redactPersonalData: false,
      redactPhones: true,
      companyDomains: ['a.example', 'b.example'],
      customPatterns: ['T::T\\d'],
      policyPath: 'p.json',
      installHook: true,
      editorRecommendation: false,
      licenseKey: 'KEY-1',
      gitDiff: true,
      json: true,
      quiet: true,
      help: false,
      version: false
    });
  });

  test('aliases for mcp, help, version and quiet', function () {
    assert.equal(cli.parseArgs(['--mcp']).command, 'mcp');
    assert.equal(cli.parseArgs(['mcp']).command, 'mcp');
    assert.equal(cli.parseArgs(['-h']).help, true);
    assert.equal(cli.parseArgs(['--help']).help, true);
    assert.equal(cli.parseArgs(['-v']).version, true);
    assert.equal(cli.parseArgs(['--version']).version, true);
    assert.equal(cli.parseArgs(['--quiet']).quiet, true);
  });

  test('takes the license from $PASTESHIELD_LICENSE unless --license is given', async function () {
    await h.withEnv({ PASTESHIELD_LICENSE: 'ENV-KEY' }, function () {
      assert.equal(cli.parseArgs(['scan']).licenseKey, 'ENV-KEY');
      assert.equal(cli.parseArgs(['scan', '--license', 'ARG-KEY']).licenseKey, 'ARG-KEY');
    });
  });

  test('keeps unknown flags and value flags without a value as positionals', function () {
    var o = cli.parseArgs(['--weird', 'sanitize', '--vault']);
    assert.equal(o.command, 'sanitize');
    assert.equal(o.vaultPath, '');
    assert.deepEqual(o.positionals, ['--weird', '--vault']);
  });
});

test('readStdinSync returns piped input, or empty text when stdin cannot be read', async function () {
  assert.equal(await h.withStdin('piped text', function () { return cli.readStdinSync(); }), 'piped text');
  var eagain = Object.assign(new Error('EAGAIN: resource temporarily unavailable, read'), { code: 'EAGAIN' });
  assert.equal(await h.withStdin(eagain, function () { return cli.readStdinSync(); }), '');
});

test.describe('vault files', function () {
  test('saveVaultToFile writes a private (0600) vault that loadVaultFromFile restores, numbering included', function (t) {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 2, 3, 4, 5) });
    var file = path.join(tmp('vault'), 'session.vault.json');
    var vault = Core.createVault();
    vault.sanitize('k=' + F.OPENAI_KEY);
    cli.saveVaultToFile(vault, file);
    var saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.version, Core.VERSION);
    assert.equal(saved.updatedAt, '2026-01-02T03:04:05.000Z');
    assert.equal(saved.warning, 'LOCAL SECRET VAULT — DO NOT COMMIT TO GIT');
    assert.deepEqual(saved.tokenToSecret, { '<OPENAI_KEY_1>': F.OPENAI_KEY });
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);

    var loaded = Core.createVault();
    cli.loadVaultFromFile(loaded, file);
    assert.equal(loaded.restore('<OPENAI_KEY_1>').restoredText, F.OPENAI_KEY);
    assert.equal(loaded.sanitize('again ' + F.OPENAI_KEY).sanitizedText, 'again <OPENAI_KEY_1>');
    assert.equal(loaded.sanitize('next ' + F.ANTHROPIC_KEY).sanitizedText, 'next <OPENAI_KEY_2>');
  });

  test('saveVaultToFile without a path is a no-op', function () {
    assert.doesNotThrow(function () { cli.saveVaultToFile(Core.createVault(), ''); });
  });

  test('loadVaultFromFile ignores missing paths and files, and merges whatever maps a file has', function () {
    var dir = tmp('load');
    var vault = Core.createVault();
    cli.loadVaultFromFile(vault, '');
    cli.loadVaultFromFile(vault, path.join(dir, 'missing.vault.json'));
    fs.writeFileSync(path.join(dir, 'null.vault.json'), 'null');
    cli.loadVaultFromFile(vault, path.join(dir, 'null.vault.json'));
    assert.equal(vault.size(), 0);
    fs.writeFileSync(path.join(dir, 'partial.vault.json'), JSON.stringify({ tokenToSecret: { '<EMAIL_1>': F.EMAIL } }));
    cli.loadVaultFromFile(vault, path.join(dir, 'partial.vault.json'));
    assert.equal(vault.restore('<EMAIL_1>').restoredText, F.EMAIL);
    assert.equal(vault.entries()[0].category, 'SECRET', 'no metadata in the file');
  });
});

test('collectFilesRecursive walks folders, skips dependency/build folders, and names what it leaves out (#190)', function () {
  var dir = h.writeTree(tmp('walk'), {
    'a.txt': 'a',
    'sub/b.txt': 'b',
    'node_modules/x.js': 'x',
    '.git/config': 'c',
    'dist/out.js': 'o',
    'vendor/lib.js': 'v'
  });
  fs.writeFileSync(path.join(dir, 'big.bin'), Buffer.alloc(5 * 1024 * 1024 + 1));
  fs.writeFileSync(path.join(dir, 'big.log'), Buffer.alloc(5 * 1024 * 1024 + 1, 120));
  fs.symlinkSync(dir, path.join(dir, 'sub', 'loop'));
  var walk = function (target, maxFiles) {
    var acc = { files: [], notRead: [], seen: {}, maxFiles: maxFiles || 250 };
    cli.collectFilesRecursive(target, acc, false);
    return { files: acc.files.map(function (f) { return path.relative(dir, f); }).sort(), notRead: acc.notRead };
  };
  assert.deepEqual(walk(dir), { files: ['a.txt', path.join('sub', 'b.txt')], notRead: [path.join(dir, 'big.log') + ': over 5 MB'] });
  assert.deepEqual(walk(path.join(dir, 'big.log')).files, ['big.log'], 'a named file is read whatever its size');
  assert.deepEqual(walk(path.join(dir, 'dist')).files, [path.join('dist', 'out.js')], 'and so is a named build folder');
  assert.deepEqual(walk(path.join(dir, 'missing')), { files: [], notRead: [path.join(dir, 'missing') + ': cannot be read'] });
  assert.deepEqual(walk(dir, 1), { files: ['a.txt'], notRead: ['everything after the first 1 files'] });
});

test('demo shows the sanitize -> AI reply -> restore round trip', async function () {
  var res = await h.captureOutput(function () { return cli.runDemo(); });
  assert.equal(res.result, 0);
  var sections = res.stdout.split(/\n\[\d\] /);
  assert.match(sections[2], /^SANITIZED PROMPT SAFE FOR CHATGPT \/ CLAUDE \/ CURSOR \(4 redacted\):/);
  assert.ok(sections[2].includes('OPENAI_API_KEY=<OPENAI_KEY_1>'));
  assert.ok(!sections[2].includes('sk-proj-EXAMPLE'));
  assert.ok(sections[3].includes('llmApiKey: "<OPENAI_KEY_1>"'));
  assert.ok(sections[3].includes('dbConnection: "<DB_URI_1>"'));
  assert.match(sections[4], /^1-CLICK LOCAL RESTORATION \(4 credentials restored in <1ms\):/);
  assert.ok(sections[4].includes('llmApiKey: "sk-proj-EXAMPLE000000000000000000000001"'));
  assert.ok(sections[4].includes('alertRecipient: "secops@acme-payments.example"'));
});

test.describe('team policy', function () {
  test('applyRepoPolicy merges .pasteshield.json from the working directory into the options', async function () {
    var dir = tmp('policy');
    fs.writeFileSync(path.join(dir, '.pasteshield.json'), JSON.stringify({
      redactEmails: false,
      redactInternalIps: false,
      entropy: false,
      redactPersonalData: false,
      redactPhones: true,
      companyDomains: ['corp.example', 'acme.internal'],
      customPatterns: ['T::T\\d']
    }));
    var o = args(['sanitize', '--domain', 'corp.example']);
    var parsed = await withCwd(dir, function () { return cli.applyRepoPolicy(o); });
    assert.equal(parsed.valid, true);
    assert.equal(o.redactEmails, false);
    assert.equal(o.redactInternalIps, false);
    assert.equal(o.entropyDetection, false);
    assert.equal(o.redactPersonalData, false);
    assert.equal(o.redactPhones, true);
    assert.deepEqual(o.companyDomains, ['corp.example', 'acme.internal'], 'domains are not duplicated');
    assert.deepEqual(o.customPatterns, ['T::T\\d']);
  });

  test('CLI opt-outs win over the policy, and a policy without flags leaves them alone', function () {
    var dir = tmp('policy-flags');
    var on = path.join(dir, 'on.json');
    fs.writeFileSync(on, JSON.stringify({ redactEmails: true, redactInternalIps: true }));
    var o = args(['sanitize', '--no-emails', '--no-ips', '--policy', on]);
    cli.applyRepoPolicy(o);
    assert.equal(o.redactEmails, false);
    assert.equal(o.redactInternalIps, false);
    var bare = path.join(dir, 'bare.json');
    fs.writeFileSync(bare, JSON.stringify({ companyDomains: ['x.example'] }));
    var o2 = args(['sanitize', '--policy', bare]);
    cli.applyRepoPolicy(o2);
    assert.equal(o2.redactEmails, true);
    assert.equal(o2.redactInternalIps, true);
    assert.equal(o2.entropyDetection, true);
    assert.equal(o2.redactPersonalData, true);
    assert.equal(o2.redactPhones, false);
    assert.deepEqual(o2.companyDomains, ['x.example']);
  });

  test('no policy file, or an unreadable one, changes nothing', async function () {
    var dir = tmp('no-policy');
    var o = args(['scan']);
    assert.equal(await withCwd(dir, function () { return cli.applyRepoPolicy(o); }), null);
    fs.writeFileSync(path.join(dir, 'broken.json'), '{oops');
    var o2 = args(['scan', '--policy', path.join(dir, 'broken.json')]);
    assert.equal(cli.applyRepoPolicy(o2), null);
    assert.deepEqual(o2.companyDomains, []);
    assert.deepEqual(o2.policyProblems, [path.join(dir, 'broken.json') + ': not valid JSON']);
    var o3 = args(['scan', '--policy', 'missing.json']);
    assert.equal(cli.applyRepoPolicy(o3), null);
    assert.deepEqual(o3.policyProblems, ['missing.json: not found']);
  });

  test('a broken policy or rule never passes as clean, and sanitize and pack say so (#207)', async function () {
    var dir = h.writeTree(tmp('broken-rules'), { 'note.txt': 'ticket FINOPS-1234' });
    var note = path.join(dir, 'note.txt');
    fs.writeFileSync(path.join(dir, '.pasteshield.json'), '{"customPatterns": ["TICKET::FINOPS-1"],}');
    function run(fn, argv) {
      return withCwd(dir, function () {
        return h.captureOutput(function () {
          var o = args(argv);
          cli.applyRepoPolicy(o);
          return fn(o);
        });
      });
    }
    var free = await run(cli.runScan, ['scan', note]);
    assert.equal(free.result, 1);
    assert.match(free.stdout, /Rules not applied: 1 \(\.pasteshield\.json: not valid JSON\)\n/);
    assert.match(free.stdout, /Status: INCOMPLETE/);
    var json = await run(cli.runScan, ['scan', note, '--json']);
    assert.deepEqual(JSON.parse(json.stdout).rulesNotApplied, ['.pasteshield.json: not valid JSON']);
    var quiet = await run(cli.runSanitize, ['sanitize', note, '-q']);
    assert.match(quiet.stderr, /Rules not applied: 1 \(\.pasteshield\.json: not valid JSON\)/);

    fs.writeFileSync(path.join(dir, '.pasteshield.json'), '{"customPatterns": ["TICKET::FINOPS-("]}');
    await h.withFetch(gumroadFake.createFakeGumroad().fetch, async function () {
      var pro = await run(cli.runScan, ['scan', note, '--license', KEYS.PRO]);
      assert.equal(pro.result, 1);
      assert.match(pro.stdout, /Rules Not Applied:\*\* 1 \(TICKET: Unterminated group\)/);
      assert.match(pro.stdout, /INCOMPLETE/);
      var pack = await run(cli.runPack, ['pack', note, '--license', KEYS.PRO]);
      assert.match(pack.stderr, /Rules not applied: 1 \(TICKET: Unterminated group\)/);
    });
  });

  test('team rules that need Pro never pass as clean without a valid key; the untouched starter policy does (#215)', async function () {
    var dir = tmp('gated-rules');
    gitInit(dir);
    h.writeTree(dir, { 'hit.txt': 'x ACME-123 build.corp.acme.example\n' });
    var hit = path.join(dir, 'hit.txt');
    var policy = path.join(dir, '.pasteshield.json');
    var skipped = ['corp.acme.example: needs PasteShield Pro', 'T: needs PasteShield Pro'];
    function run(fn, argv) {
      return withCwd(dir, function () {
        return h.captureOutput(function () {
          var o = args(argv);
          cli.applyRepoPolicy(o);
          return fn(o);
        });
      });
    }
    var plain = await run(cli.runScan, ['scan', hit]);
    assert.equal(plain.result, 0);
    assert.match(plain.stdout, /inspected\nStatus: CLEAN/);

    fs.writeFileSync(policy, '{"companyDomains":["corp.acme.example"],"customPatterns":[{"name":"T","pattern":"ACME-\\\\d+"}]}');
    var diff = '--- a/hit.txt\n+++ b/hit.txt\n@@ -0,0 +1 @@\n+x ACME-123 build.corp.acme.example\n';
    function gate(argv) { return withGit(function () { return diff; }, function () { return run(cli.runPreCommit, argv); }); }
    await h.withFetch(gumroadFake.createFakeGumroad().fetch, async function () {
      var runs = [await gate(['pre-commit', '--policy', policy]), await run(cli.runScan, ['scan', hit]), await gate(['pre-commit', '--policy', policy, '--license', 'BAD-KEY'])];
      runs.forEach(function (out) {
        assert.equal(out.result, 1);
        assert.ok(out.stdout.indexOf('Rules not applied: 2 (' + skipped.join(', ') + ')\nPass --license') > 0, out.stdout);
        assert.match(out.stdout, /Status: INCOMPLETE/);
        assert.doesNotMatch(out.stdout, /CLEAN/);
      });
      var json = await run(cli.runScan, ['scan', hit, '--json']);
      assert.equal(json.result, 1);
      assert.deepEqual(JSON.parse(json.stdout).rulesNotApplied, skipped);
      var pro = await run(cli.runScan, ['scan', hit, '--json', '--license', KEYS.PRO]);
      assert.equal(pro.result, 2);
      assert.deepEqual(JSON.parse(pro.stdout).rulesNotApplied, []);
    });

    fs.unlinkSync(policy);
    await run(cli.runInitPolicy, ['init-policy', '--no-editor-recommendation']);
    var starter = await run(cli.runScan, ['scan', hit]);
    assert.equal(starter.result, 0);
    assert.match(starter.stdout, /Status: CLEAN/);
  });

  test('init-policy writes a starter policy once and installs the pre-commit hook in a git checkout', async function () {
    var dir = tmp('init');
    gitInit(dir);
    var policyFile = path.join(dir, '.pasteshield.json');
    var hookFile = path.join(dir, '.git', 'hooks', 'pre-commit');
    var first = await withCwd(dir, function () {
      return h.captureOutput(function () { return cli.runInitPolicy(args(['init-policy', '--install-hook'])); });
    });
    assert.equal(first.result, 0);
    assert.equal(first.stdout,
      '[PasteShield] Created team policy: ' + policyFile + '\n' +
      '[PasteShield] Recommended the VS Code extension to teammates: ' + path.join(fs.realpathSync(dir), '.vscode', 'extensions.json') + '\n' +
      '[PasteShield] Installed Git pre-commit secret gate: ' + hookFile + '\n');
    var policy = Core.parsePolicyConfig(fs.readFileSync(policyFile, 'utf8'));
    assert.equal(policy.valid, true);
    assert.equal(policy.teamName, 'Engineering');
    assert.deepEqual(policy.companyDomains, ['internal.company.example']);
    assert.equal(policy.customPatterns[0].name, 'INTERNAL_TICKET_TOKEN');
    assert.equal(fs.readFileSync(hookFile, 'utf8'),
      '#!/bin/sh\n# PasteShield zero-cloud staged secret gate\n' +
      'if command -v pasteshield >/dev/null 2>&1; then\n  exec pasteshield pre-commit\nfi\n' +
      'exec npx --yes pasteshield@' + Core.VERSION + ' pre-commit\n');
    if (process.platform !== 'win32') assert.equal(fs.statSync(hookFile).mode & 0o777, 0o755);

    fs.writeFileSync(policyFile, '{"teamName":"Edited"}');
    var second = await h.captureOutput(function () { return cli.runInitPolicy(args(['init-policy', '--policy', policyFile])); });
    assert.equal(second.stdout, '[PasteShield] Policy already exists: ' + policyFile + '\n');
    assert.equal(fs.readFileSync(policyFile, 'utf8'), '{"teamName":"Edited"}');
  });

  test('init-policy --install-hook keeps a foreign pre-commit hook and upgrades its own (#15)', async function () {
    var dir = tmp('init-hooks');
    gitInit(dir);
    var hookFile = path.join(dir, '.git', 'hooks', 'pre-commit');
    var install = function () {
      return withCwd(dir, function () {
        return h.captureOutput(function () { return cli.runInitPolicy(args(['init-policy', '--install-hook'])); });
      });
    };

    fs.writeFileSync(hookFile, '#!/bin/sh\nnpm run lint\n');
    var foreign = await install();
    assert.equal(foreign.result, 1);
    assert.equal(fs.readFileSync(hookFile, 'utf8'), '#!/bin/sh\nnpm run lint\n');
    assert.match(foreign.stderr, /Kept your existing Git pre-commit hook/);
    assert.match(foreign.stderr, new RegExp('Add this line to it to run the secret gate: npx --yes pasteshield@' +
      Core.VERSION.replace(/\./g, '\\.') + ' pre-commit\\n$'));

    fs.writeFileSync(hookFile, '#!/bin/sh\n# PasteShield zero-cloud staged secret gate\nnpx --yes github:963239327/pasteshield-secret-sanitizer pre-commit\n');
    var upgrade = await install();
    assert.equal(upgrade.result, 0);
    assert.match(fs.readFileSync(hookFile, 'utf8'), new RegExp('pasteshield@' + Core.VERSION.replace(/\./g, '\\.') + ' pre-commit\\n$'));

    if (process.platform === 'win32') return;
    var bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'pasteshield'), '#!/bin/sh\necho "local cli: $*"\nexit 3\n', { mode: 0o755 });
    var run = childProcess.spawnSync('/bin/sh', [hookFile], { encoding: 'utf8', env: { PATH: bin + ':/usr/bin:/bin' } });
    assert.equal(run.stdout, 'local cli: pre-commit\n', 'the hook prefers the CLI on PATH');
    assert.equal(run.status, 3, 'and passes on its exit code');
  });

  test('init-policy --install-hook outside a git checkout writes the policy and says no hook was installed (#34)', async function () {
    var dir = tmp('init-nogit');
    var notARepo = function () { throw new Error('fatal: not a git repository'); };
    var res = await withCwd(dir, function () {
      return withGit(notARepo, function () {
        return h.captureOutput(function () { return cli.runInitPolicy(args(['init-policy', '--install-hook'])); });
      });
    });
    assert.equal(res.result, 1);
    assert.equal(res.stdout, '[PasteShield] Created team policy: ' + path.join(dir, '.pasteshield.json') + '\n' +
      '[PasteShield] Recommended the VS Code extension to teammates: ' + path.join(dir, '.vscode', 'extensions.json') + '\n');
    assert.equal(res.stderr, '[PasteShield] Not inside a Git checkout: no pre-commit hook installed. Run this again inside your repository.\n');
    assert.equal(fs.existsSync(path.join(dir, '.git')), false);
  });

  test('init-policy --install-hook puts the hook where git runs it: subfolders, husky, core.hooksPath, worktrees (#34)', async function () {
    var install = function (cwd) {
      return withCwd(cwd, function () {
        return h.captureOutput(function () { return cli.runInitPolicy(args(['init-policy', '--install-hook'])); });
      });
    };
    var git = function (dir, argv) { childProcess.execFileSync('git', ['-C', dir].concat(argv)); };
    var expectHook = async function (cwd, hookFile) {
      var res = await install(cwd);
      assert.equal(res.result, 0);
      assert.match(res.stdout, new RegExp('Installed Git pre-commit secret gate: ' + hookFile.replace(/[.\\/]/g, '\\$&') + '\n$'));
      assert.match(fs.readFileSync(hookFile, 'utf8'), /# PasteShield zero-cloud staged secret gate/);
    };

    var plain = tmp('hook-subdir');
    gitInit(plain);
    fs.mkdirSync(path.join(plain, 'src'));
    await expectHook(path.join(plain, 'src'), path.join(plain, '.git', 'hooks', 'pre-commit'));

    var husky = tmp('hook-husky');
    gitInit(husky);
    git(husky, ['config', 'core.hooksPath', '.husky/_']);
    fs.mkdirSync(path.join(husky, '.husky', '_'), { recursive: true });
    fs.writeFileSync(path.join(husky, '.husky', '_', 'pre-commit'), '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n');
    await expectHook(husky, path.join(husky, '.husky', 'pre-commit'));
    assert.equal(fs.readFileSync(path.join(husky, '.husky', '_', 'pre-commit'), 'utf8'), '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n', 'husky\'s generated hook is left alone');

    var custom = tmp('hook-custom');
    gitInit(custom);
    git(custom, ['config', 'core.hooksPath', 'tools/hooks']);
    await expectHook(custom, path.join(custom, 'tools', 'hooks', 'pre-commit'));
    assert.equal(fs.existsSync(path.join(custom, '.git', 'hooks', 'pre-commit')), false);

    var main = tmp('hook-main');
    gitInit(main);
    git(main, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init']);
    var linked = path.join(tmp('hook-linked'), 'wt');
    git(main, ['worktree', 'add', '-q', linked]);
    await expectHook(linked, path.join(fs.realpathSync(main), '.git', 'hooks', 'pre-commit'));
  });

  test('from a subfolder, init-policy writes the top-level policy the hook reads, and scans find it (#39)', async function () {
    var top = tmp('policy-top');
    gitInit(top);
    var src = path.join(top, 'src');
    fs.mkdirSync(src);
    var policyFile = path.join(fs.realpathSync(top), '.pasteshield.json');
    var res = await withCwd(src, function () {
      return h.captureOutput(function () { return cli.runInitPolicy(args(['init-policy'])); });
    });
    assert.equal(res.stdout, '[PasteShield] Created team policy: ' + policyFile + '\n' +
      '[PasteShield] Recommended the VS Code extension to teammates: ' + path.join(fs.realpathSync(top), '.vscode', 'extensions.json') + '\n');
    assert.equal(fs.existsSync(path.join(src, '.pasteshield.json')), false);
    assert.equal(fs.existsSync(path.join(src, '.vscode')), false, 'the recommendation goes in the top folder too');

    fs.writeFileSync(policyFile, JSON.stringify({ entropy: false }));
    var o = args(['scan']);
    assert.equal((await withCwd(src, function () { return cli.applyRepoPolicy(o); })).valid, true);
    assert.equal(o.entropyDetection, false);

    fs.writeFileSync(path.join(src, '.pasteshield.json'), JSON.stringify({ redactEmails: false }));
    var own = args(['scan']);
    await withCwd(src, function () { return cli.applyRepoPolicy(own); });
    assert.equal(own.redactEmails, false, 'a subfolder\'s own policy wins');
    assert.equal(own.entropyDetection, true);
  });
});

test.describe('editor recommendation (#146)', function () {
  var Rec = require('../bin/editor-recommendation');
  var ID = 'craftleaf-studio.pasteshield-ai-secret-sanitizer';
  var file = function (dir) { return path.join(dir, '.vscode', 'extensions.json'); };
  var write = function (dir, text) { fs.mkdirSync(path.dirname(file(dir)), { recursive: true }); fs.writeFileSync(file(dir), text); };

  test('creates the file, then leaves it alone on a second run', function () {
    var dir = tmp('rec-new');
    assert.deepEqual(Rec.recommend(dir), { status: 'created', file: file(dir) });
    var once = fs.readFileSync(file(dir), 'utf8');
    assert.equal(once, '{\n  "recommendations": [\n    "' + ID + '"\n  ]\n}\n');
    assert.deepEqual(Rec.recommend(dir), { status: 'present', file: file(dir) });
    assert.equal(fs.readFileSync(file(dir), 'utf8'), once);
    assert.equal(Rec.describe({ status: 'present', file: file(dir) }), '');
  });

  test('merges into an existing file and keeps every other entry in order', function () {
    var dir = tmp('rec-merge');
    write(dir, JSON.stringify({ recommendations: ['dbaeumer.vscode-eslint', 'esbenp.prettier-vscode'], other: 1 }));
    var res = Rec.recommend(dir);
    assert.equal(res.status, 'added');
    assert.equal(Rec.describe(res), 'Recommended the VS Code extension to teammates: ' + file(dir));
    assert.deepEqual(JSON.parse(fs.readFileSync(file(dir), 'utf8')),
      { recommendations: ['dbaeumer.vscode-eslint', 'esbenp.prettier-vscode', ID], other: 1 });
    var noList = tmp('rec-nolist');
    write(noList, '{"unwantedRecommendations":["ms-python.python"]}');
    assert.equal(Rec.recommend(noList).status, 'added');
    assert.deepEqual(JSON.parse(fs.readFileSync(file(noList), 'utf8')), { unwantedRecommendations: ['ms-python.python'], recommendations: [ID] });
  });

  test('respects an ID already listed in any case, or listed as unwanted', function () {
    var listed = tmp('rec-listed');
    write(listed, '{"recommendations":["CraftLeaf-Studio.PasteShield-AI-Secret-Sanitizer"]}');
    assert.equal(Rec.recommend(listed).status, 'present');
    var unwanted = tmp('rec-unwanted');
    var text = '{"recommendations":[],"unwantedRecommendations":["' + ID + '"]}';
    write(unwanted, text);
    assert.equal(Rec.recommend(unwanted).status, 'unwanted');
    assert.equal(fs.readFileSync(file(unwanted), 'utf8'), text);
  });

  test('leaves a file it cannot read as plain JSON untouched and says what to add', function () {
    ['{\n  // team picks\n  "recommendations": []\n}\n', '[]', 'null', '{"recommendations":"x"}'].forEach(function (text, i) {
      var dir = tmp('rec-bad-' + i);
      write(dir, text);
      var res = Rec.recommend(dir);
      assert.equal(res.status, 'unreadable', text);
      assert.equal(fs.readFileSync(file(dir), 'utf8'), text);
      assert.equal(Rec.describe(res), 'Left ' + file(dir) + ' unchanged (not plain JSON). To recommend PasteShield to teammates, add "' +
        ID + '" to its "recommendations".');
    });
  });

  test('init-policy --no-editor-recommendation writes only the policy', async function () {
    var dir = tmp('rec-optout');
    var notARepo = function () { throw new Error('fatal: not a git repository'); };
    var res = await withCwd(dir, function () {
      return withGit(notARepo, function () {
        return h.captureOutput(function () { return cli.runInitPolicy(args(['init-policy', '--no-editor-recommendation'])); });
      });
    });
    assert.equal(res.result, 0);
    assert.equal(res.stdout, '[PasteShield] Created team policy: ' + path.join(dir, '.pasteshield.json') + '\n');
    assert.equal(fs.existsSync(path.join(dir, '.vscode')), false);
  });
});

test.describe('pre-commit', function () {
  test('stops when git cannot give the staged diff, passes when nothing is staged (#219)', async function () {
    var commands = [];
    var notARepo = function (cmd) {
      commands.push(cmd);
      throw new Error('fatal: not a git repository');
    };
    var out = await h.captureOutput(function () { return withGit(notARepo, function () { return cli.runPreCommit(args(['pre-commit'])); }); });
    assert.equal(out.result, 1);
    assert.equal(out.stderr, '[PasteShield] Commit stopped: the staged diff could not be read (fatal: not a git repository).\n');
    assert.deepEqual(commands, [GitDiff.diffCommand('--cached')]);
    var fatal = function () { throw Object.assign(new Error('Command failed'), { stderr: Buffer.from('fatal: bad config line 1\nmore\n') }); };
    out = await h.captureOutput(function () { return withGit(fatal, function () { return cli.runPreCommit(args(['pre-commit'])); }); });
    assert.match(out.stderr, /\(fatal: bad config line 1\)\.\n$/);
    for (var staged of ['', '  \n']) {
      assert.equal(await withGit(function () { return staged; }, function () { return cli.runPreCommit(args(['pre-commit'])); }), 0);
    }
  });

  test('blocks a commit that adds a secret; removed lines do not count', async function () {
    var diff = ['diff --git a/owners.txt b/owners.txt', '--- a/owners.txt', '+++ b/owners.txt', '-owner old@example.org', '+owner ' + F.EMAIL].join('\n');
    var res = await withGit(function () { return diff; }, function () {
      return h.captureOutput(function () { return cli.runPreCommit(args(['pre-commit'])); });
    });
    assert.equal(res.result, 1);
    assert.ok(res.stdout.includes('Status: FOUND 1 potential secret exposure(s):\n  [MEDIUM] owners.txt:1  EMAIL -> <EMAIL_1> (de••••••••io)\n'));
  });

  test('names the file and its line for each finding in a multi-file commit (#7)', async function () {
    var diff = [
      'diff --git a/config/db.yml b/config/db.yml',
      '--- a/config/db.yml',
      '+++ b/config/db.yml',
      '@@ -4,2 +4,3 @@ services:',
      ' a: 1',
      ' b: 2',
      '+db: postgres://u:TestOnlyDbPass9@10.0.0.5:5432/x',
      'diff --git a/src/app.js b/src/app.js',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/app.js',
      '@@ -0,0 +1,4 @@',
      '+// one',
      '+// two',
      '+// three',
      '+const k = "' + F.GITHUB_PAT + '";'
    ].join('\n');
    var res = await withGit(function () { return diff; }, function () {
      return h.captureOutput(function () { return cli.runPreCommit(args(['pre-commit'])); });
    });
    assert.equal(res.result, 1);
    assert.ok(res.stdout.includes('2 target(s) inspected'));
    assert.match(res.stdout, / config\/db\.yml:6  DB_URI /);
    assert.match(res.stdout, / src\/app\.js:4  GITHUB_TOKEN /);
  });

  test('blocks a password in a URL as CRITICAL even though scans skip emails (#19)', async function () {
    var diff = ['+++ b/compose.env', '+REDIS_URL=redis://:EXAMPLEpw' + '77@redis:6379/0', '+GIT=https://alice:EXAMPLEpw' + '123@git.example.com/a.git'].join('\n');
    var res = await withGit(function () { return diff; }, function () {
      return h.captureOutput(function () { return cli.runPreCommit(args(['pre-commit'])); });
    });
    assert.equal(res.result, 1);
    assert.match(res.stdout, /\[CRITICAL\] compose\.env:1  DB_URI /);
    assert.match(res.stdout, /\[CRITICAL\] compose\.env:2  URL_PASSWORD /);
  });

  test('blocks a staged Slack webhook URL (#27)', async function () {
    var diff = ['+++ b/.env', '+SLACK_WEBHOOK=https://hooks.slack.com/services/T0AAAAAAA/B0BBBBBBB/' + 'EXAMPLEwebhook0000000000'].join('\n');
    var res = await withGit(function () { return diff; }, function () {
      return h.captureOutput(function () { return cli.runPreCommit(args(['pre-commit'])); });
    });
    assert.equal(res.result, 1);
    assert.match(res.stdout, /\[CRITICAL\] \.env:1  WEBHOOK_URL /);
  });

  test('blocks a staged mysql -p password (#28)', async function () {
    var diff = ['+++ b/deploy.sh', '+mysql -uroot -pEXAMPLEpw' + '01 app < dump.sql'].join('\n');
    var res = await withGit(function () { return diff; }, function () {
      return h.captureOutput(function () { return cli.runPreCommit(args(['pre-commit'])); });
    });
    assert.equal(res.result, 1);
    assert.match(res.stdout, /\[CRITICAL\] deploy\.sh:1  CLI_PASSWORD /);
  });

  test('reads a staged diff over 1 MB, and stops the commit when it cannot (#190)', async function () {
    var dir = h.writeTree(tmp('big-diff'), { 'dump.sql': ('-- ' + 'row '.repeat(1000) + '\n').repeat(300) + 'DB_PASSWORD=' + 'Tr0ub4dor-Horse88' + '\n' });
    gitInit(dir);
    childProcess.execFileSync('git', ['add', 'dump.sql'], { cwd: dir });
    var res = h.runNode([h.CLI_PATH, 'pre-commit'], { cwd: dir });
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(res.stdout, /dump\.sql:301 /);

    var over = await withGit(function () { throw Object.assign(new Error('spawnSync /bin/sh ENOBUFS'), { code: 'ENOBUFS' }); }, function () {
      return h.captureOutput(function () { return cli.runPreCommit(args(['pre-commit'])); });
    });
    assert.equal(over.result, 1);
    assert.match(over.stderr, /was not scanned/);
  });

  test('lets a clean staged change through', async function () {
    var res = await withGit(function () { return '+++ b/readme.md\n+just docs\n'; }, function () {
      return h.captureOutput(function () { return cli.runPreCommit(args(['pre-commit'])); });
    });
    assert.equal(res.result, 0);
    assert.ok(res.stdout.includes('Status: CLEAN'));
  });

  test('blocks an unquoted .env assignment on an added line (#2)', async function () {
    var diff = ['diff --git a/app.env b/app.env', '--- /dev/null', '+++ b/app.env', '@@ -0,0 +1 @@', '+DB_PASSWORD=hunter2hunter2'].join('\n');
    var res = await withGit(function () { return diff; }, function () {
      return h.captureOutput(function () { return cli.runPreCommit(args(['pre-commit'])); });
    });
    assert.equal(res.result, 1);
    assert.ok(res.stdout.includes('  [HIGH] app.env:1  ENV_SECRET -> <ENV_SECRET_1> (••••••••)\n'));
  });

  test('with a Pro license blocks a custom pattern from the team policy (#1)', async function () {
    var dir = tmp('pre-commit-policy');
    fs.writeFileSync(path.join(dir, '.pasteshield.json'), JSON.stringify({
      customPatterns: [{ name: 'INTERNAL_TICKET_TOKEN', pattern: 'SEC-[A-Z0-9]{12,}' }]
    }));
    var o = args(['pre-commit', '--license', KEYS.PRO]);
    await withCwd(dir, function () { return cli.applyRepoPolicy(o); }); // as main() does before every command
    var diff = '+++ b/notes.txt\n+ticket=SEC-ABCD1234EFGH5678\n';
    var res = await withGumroad(function () {
      return withGit(function () { return diff; }, function () {
        return h.captureOutput(function () { return cli.runPreCommit(o); });
      });
    });
    assert.equal(res.result, 1);
    assert.ok(res.stdout.includes('| **HIGH** | `notes.txt:1` | `INTERNAL_TICKET_TOKEN` | `<INTERNAL_TICKET_TOKEN_1>` |'));
  });
});

test('prepareVault verifies a given license and warns (unless quiet) when it is rejected', async function () {
  var gumroad = gumroadFake.createFakeGumroad();
  await h.withFetch(gumroad.fetch, async function () {
    assert.equal((await cli.prepareVault(args(['scan']))).isPro(), false);
    assert.equal((await cli.prepareVault(args(['scan', '--license', '   ']))).isPro(), false);
    assert.equal(gumroad.calls.length, 0, 'no license, no request');
    assert.equal((await cli.prepareVault(args(['scan', '--license', KEYS.PRO]))).isPro(), true);
    var warned = await h.captureOutput(function () { return cli.prepareVault(args(['scan', '--license', KEYS.UNKNOWN])); });
    assert.equal(warned.result.isPro(), false);
    assert.equal(warned.stderr, '[PasteShield Pro] Gumroad license verification failed (invalid). Continuing in Free tier.\n');
    var quiet = await h.captureOutput(function () { return cli.prepareVault(args(['scan', '-q', '--license', KEYS.UNKNOWN])); });
    assert.equal(quiet.stderr, '');
  });
});

test.describe('sanitize', function () {
  test('sanitizes a file, prints a summary and keeps the vault for the next run', async function () {
    var dir = tmp('sanitize');
    var input = path.join(dir, 'app.env');
    fs.writeFileSync(input, 'OPENAI_API_KEY=' + F.OPENAI_KEY + '\nOWNER=' + F.EMAIL + '\n');
    var vaultFile = path.join(dir, 'session.vault.json');
    var first = await h.captureOutput(function () { return cli.runSanitize(args(['sanitize', input, '--vault', vaultFile])); });
    assert.equal(first.result, 0);
    assert.equal(first.stdout, 'OPENAI_API_KEY=<OPENAI_KEY_1>\nOWNER=<EMAIL_1>\n');
    assert.equal(first.stderr, '[PasteShield] Redacted 2 secret(s) across 2 detector(s) -> vault saved to ' + vaultFile + '\n');

    await assert.rejects(h.withStdin(h.BINARY_HEAD, function () { return cli.runSanitize(args(['sanitize'])); }), /^Error: the input is not text PasteShield can read/);
    var second = await h.withStdin('owner ' + F.EMAIL + ', backup ops@example.net', function () {
      return h.captureOutput(function () { return cli.runSanitize(args(['sanitize', '--vault', vaultFile, '-q'])); });
    });
    assert.equal(second.stdout, 'owner <EMAIL_1>, backup <EMAIL_2>');
    assert.equal(second.stderr, '');
  });

  test('--json prints the structured result', async function () {
    var res = await h.withStdin('mail ' + F.EMAIL, function () {
      return h.captureOutput(function () { return cli.runSanitize(args(['sanitize', '--json'])); });
    });
    var json = JSON.parse(res.stdout);
    assert.equal(json.sanitizedText, 'mail <EMAIL_1>');
    assert.equal(json.totalRedactions, 1);
    assert.deepEqual(json.countsByCategory, { EMAIL: 1 });
    assert.equal(res.stderr, '[PasteShield] Redacted 1 secret(s) across 1 detector(s)\n');
  });

  test('explains that Pro rules were skipped without a license', async function () {
    var res = await h.withStdin('host api.corp.example', function () {
      return h.captureOutput(function () { return cli.runSanitize(args(['sanitize', '--domain', 'corp.example', '--pattern', 'T::T\\d'])); });
    });
    assert.equal(res.stdout, 'host api.corp.example');
    assert.equal(res.stderr,
      '[PasteShield] Redacted 0 secret(s) across 0 detector(s)\n' +
      '[PasteShield Pro] 2 custom domain/regex rule(s) skipped (pass --license <GUMROAD_KEY> or $PASTESHIELD_LICENSE: ' + PRO_URL + ')\n');
  });

  test('applies company domains with a Pro license', async function () {
    var res = await withGumroad(function () {
      return h.withStdin('host api.corp.example', function () {
        return h.captureOutput(function () { return cli.runSanitize(args(['sanitize', '--domain', 'corp.example', '--license', KEYS.PRO, '-q'])); });
      });
    });
    assert.equal(res.stdout, 'host <COMPANY_DOMAIN_1>');
  });
});

test.describe('restore', function () {
  test('requires an existing vault', async function () {
    var noVault = await h.captureOutput(function () { return cli.runRestore(args(['restore'])); });
    assert.equal(noVault.result, 1);
    assert.equal(noVault.stderr, '[PasteShield] Error: `restore` requires `--vault <vault.json>` created during `sanitize`.\n');
    var missing = path.join(SCRATCH, 'missing.vault.json');
    var gone = await h.captureOutput(function () { return cli.runRestore(args(['restore', '--vault', missing])); });
    assert.equal(gone.result, 1);
    assert.equal(gone.stderr, '[PasteShield] Error: Vault file not found: ' + missing + '\n');
  });

  test('restores secrets from a file or stdin and reports placeholders it does not know', async function () {
    var dir = tmp('restore');
    var vaultFile = path.join(dir, 'session.vault.json');
    var vault = Core.createVault();
    vault.sanitize('k=' + F.OPENAI_KEY);
    cli.saveVaultToFile(vault, vaultFile);
    var reply = path.join(dir, 'reply.ts');
    fs.writeFileSync(reply, 'const k = "<OPENAI_KEY_1>"; // <EMAIL_4>\n');

    var fromFile = await h.captureOutput(function () { return cli.runRestore(args(['restore', reply, '--vault', vaultFile])); });
    assert.equal(fromFile.result, 0);
    assert.equal(fromFile.stdout, 'const k = "' + F.OPENAI_KEY + '"; // <EMAIL_4>\n');
    assert.equal(fromFile.stderr, '[PasteShield] Restored 1 placeholder(s) (1 unresolved: <EMAIL_4>)\n');

    vault.tokenToSecret['<ENV_SECRET_1>'] = 'W1&n@2';
    cli.saveVaultToFile(vault, vaultFile);
    var escaped = await h.withStdin('value="&lt;ENV_SECRET_1&gt;" u:%3CENV_SECRET_1%3E@h <ENV\\_SECRET\\_1> &lt;EMAIL_4&gt;', function () {
      return h.captureOutput(function () { return cli.runRestore(args(['restore', '--vault', vaultFile])); });
    });
    assert.equal(escaped.stdout, 'value="W1&amp;n@2" u:W1%26n%402@h W1&n@2 &lt;EMAIL_4&gt;', '#212');
    assert.equal(escaped.stderr, '[PasteShield] Restored 3 placeholder(s) (1 unresolved: <EMAIL_4>)\n');

    var fromStdin = await h.withStdin('<OPENAI_KEY_1>', function () {
      return h.captureOutput(function () { return cli.runRestore(args(['restore', '--vault', vaultFile])); });
    });
    assert.equal(fromStdin.stdout, F.OPENAI_KEY);
    assert.equal(fromStdin.stderr, '[PasteShield] Restored 1 placeholder(s)\n');

    var quiet = await h.withStdin('<OPENAI_KEY_1>', function () {
      return h.captureOutput(function () { return cli.runRestore(args(['restore', '--vault', vaultFile, '--quiet'])); });
    });
    assert.equal(quiet.stderr, '');
  });
});

test.describe('scan', function () {
  test('free scan lists masked findings per file and line, skipping vaults and binaries', async function () {
    var dir = h.writeTree(tmp('scan'), {
      'config/app.env': 'OPENAI_API_KEY=' + F.OPENAI_KEY + '\n\nname=app\n',
      'docs/readme.md': 'contact ' + F.EMAIL,
      '.pasteshield-vault.json': JSON.stringify({ tokenToSecret: { '<EMAIL_1>': F.EMAIL } }),
      'image.bin': h.BINARY_HEAD + F.EMAIL
    });
    var res = await h.captureOutput(function () { return cli.runScan(args(['scan', dir])); });
    assert.equal(res.result, 2);
    var out = res.stdout;
    assert.ok(out.startsWith('PasteShield Local Secret Scan — 2 target(s) inspected\nStatus: FOUND 2 potential secret exposure(s):\n'));
    assert.ok(out.includes('  [CRITICAL] ' + path.join(dir, 'config', 'app.env') + ':1  OPENAI_KEY -> <OPENAI_KEY_1> (sk-p••••••••89)\n'));
    assert.ok(out.includes('  [MEDIUM] ' + path.join(dir, 'docs', 'readme.md') + ':1  EMAIL -> <EMAIL_1> (de••••••••io)\n'));
    assert.ok(out.endsWith('\nTip: Unlock full Markdown Audit Reports + Custom Company Domain/Regex rules with PasteShield Pro ($9): ' + PRO_URL + '\n'));
    assert.ok(!out.includes(F.OPENAI_KEY) && !out.includes(F.EMAIL), 'raw secrets never appear');
  });

  test('a password named on the line above or in a column header, or with special characters, fails the scan (#171, #172, #174, #181)', async function () {
    var texts = ['env:\n  - name: DB_PASSWORD\n    value: Tr0ub4dor-Horse88\n', 'DB_PASSWORD=abc#Horse88Battery\n', "DB_PASSWORD='$ummer2026!Prod'\n", 'id,username,password\n1,svc,letmein\n'];
    for (var text of texts) {
      var dir = h.writeTree(tmp('leak-shapes'), { 'app.yaml': text });
      var res = await h.captureOutput(function () { return cli.runScan(args(['scan', dir, '--json'])); });
      assert.equal(res.result, 2, text);
      var findings = JSON.parse(res.stdout).findings;
      assert.deepEqual(findings.map(function (f) { return [f.line, f.category]; }), [[text.split('\n').length - 1, 'ENV_SECRET']]);
    }
  });

  test('names a file it cannot read instead of reporting CLEAN (#190)', async function () {
    var dir = h.writeTree(tmp('unreadable'), { 'locked.env': 'OWNER=' + F.EMAIL, 'ok.txt': 'clean' });
    var locked = path.join(dir, 'locked.env');
    var realRead = fs.readFileSync;
    var res = await h.withReplaced(fs, 'readFileSync', function (file) {
      if (file === locked) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return realRead.apply(fs, arguments);
    }, function () {
      return h.captureOutput(function () { return cli.runScan(args(['scan', dir])); });
    });
    assert.equal(res.result, 0);
    assert.equal(res.stdout, 'PasteShield Local Secret Scan — 1 target(s) inspected\nNot read: 1 (' + locked + ': cannot be read)\nStatus: INCOMPLETE (0 hardcoded secrets detected in what was read)\n');
  });

  test('reads long lines, big files and folders of more than 250 files (#190)', async function () {
    var secret = 'DB_PASSWORD=' + 'Tr0ub4dor-Horse88' + '\n';
    var many = {};
    for (var i = 0; i < 300; i++) many['f' + String(i).padStart(3, '0') + '.txt'] = i === 299 ? secret : 'ok\n';
    var trees = [
      { 'one.har': JSON.stringify({ pad: 'text/html '.repeat(500), password: 'Tr0ub4dor-Horse88' }) },
      { 'big.env': '#'.repeat(1100000) + '\n' + secret },
      many
    ];
    for (var tree of trees) {
      var dir = h.writeTree(tmp('scan-limits'), tree);
      var res = await h.captureOutput(function () { return cli.runScan(args(['scan', dir, '--json'])); });
      assert.equal(res.result, 2, Object.keys(tree)[0]);
      assert.equal(JSON.parse(res.stdout).findingsCount, 1);
    }
  });

  test('exits 1 when nothing could be read, with and without --json and Pro (#190)', async function () {
    var missing = path.join(tmp('scan-missing'), 'no.env');
    for (var extra of [[], ['--json'], ['--license', KEYS.PRO], ['--license', KEYS.PRO, '--json']]) {
      var res = await withGumroad(function () {
        return h.captureOutput(function () { return cli.runScan(args(['scan', missing].concat(extra))); });
      });
      assert.equal(res.result, 1, extra.join(' '));
      assert.ok(res.stdout.includes(missing + ': cannot be read'), res.stdout);
      assert.ok(!res.stdout.includes('CLEAN'));
    }
  });

  test('--json reports findings, and a clean tree, as JSON', async function () {
    var dir = h.writeTree(tmp('scan-json'), { 'owners.txt': 'owner ' + F.EMAIL });
    var dirty = await h.captureOutput(function () { return cli.runScan(args(['scan', dir, '--json'])); });
    assert.equal(dirty.result, 2);
    assert.deepEqual(JSON.parse(dirty.stdout), {
      scannedCount: 1,
      findingsCount: 1,
      findings: [{
        path: path.join(dir, 'owners.txt'),
        line: 1,
        category: 'EMAIL',
        severity: 'MEDIUM',
        placeholder: '<EMAIL_1>',
        maskedPreview: 'de••••••••io'
      }],
      notRead: [],
      rulesNotApplied: []
    });
    var clean = h.writeTree(tmp('scan-clean'), { 'a.txt': 'nothing' });
    var res = await h.captureOutput(function () { return cli.runScan(args(['scan', clean, '--json'])); });
    assert.equal(res.result, 0);
    assert.deepEqual(JSON.parse(res.stdout), { scannedCount: 1, findingsCount: 0, findings: [], notRead: [], rulesNotApplied: [] });
  });

  test('--git-diff scans only the lines added since HEAD', async function () {
    var commands = [];
    var diff = ['--- a/owners.txt', '+++ b/owners.txt', '-owner old@example.org', '+owner ' + F.EMAIL].join('\n');
    var res = await withGit(function (cmd) {
      commands.push(cmd);
      return diff;
    }, function () {
      return h.captureOutput(function () { return cli.runScan(args(['scan', '--git-diff', '--json'])); });
    });
    assert.deepEqual(commands, [GitDiff.diffCommand('HEAD')]);
    assert.deepEqual(JSON.parse(res.stdout).findings.map(function (f) { return [f.path, f.line, f.category]; }), [['owners.txt', 1, 'EMAIL']]);
  });

  test('--git-diff reads added lines without their + marker (#2)', async function () {
    var diff = ['--- a/app.env', '+++ b/app.env', '-API_SECRET=removedValue1', '+API_SECRET=addedValue22'].join('\n');
    var res = await withGit(function () { return diff; }, function () {
      return h.captureOutput(function () { return cli.runScan(args(['scan', '--git-diff', '--json'])); });
    });
    assert.equal(res.result, 2);
    assert.deepEqual(JSON.parse(res.stdout).findings.map(function (f) { return [f.line, f.category, f.maskedPreview]; }), [
      [1, 'ENV_SECRET', '••••••••']
    ]);
  });

  test('with a Pro license applies company domains and custom patterns (#1)', async function () {
    var dir = h.writeTree(tmp('scan-pro-rules'), { 'deploy.yaml': 'ingress: https://billing.corp.example/settle\nticket: FINOPS-4096\n' });
    var res = await withGumroad(function () {
      return h.captureOutput(function () {
        return cli.runScan(args(['scan', dir, '--json', '--license', KEYS.PRO, '--domain', 'corp.example', '--pattern', 'CORP_TICKET::FINOPS-\\d{4}']));
      });
    });
    assert.equal(res.result, 2);
    assert.deepEqual(JSON.parse(res.stdout).findings.map(function (f) { return [f.line, f.category, f.placeholder]; }), [
      [1, 'COMPANY_DOMAIN', '<COMPANY_DOMAIN_1>'],
      [2, 'CORP_TICKET', '<CORP_TICKET_1>']
    ]);
  });

  test('with a Pro license prints the Markdown audit report (or its JSON)', async function () {
    var dir = h.writeTree(tmp('scan-pro'), { 'app.env': 'OPENAI_API_KEY=' + F.OPENAI_KEY });
    var report = await withGumroad(function () {
      return h.captureOutput(function () { return cli.runScan(args(['scan', dir, '--license', KEYS.PRO])); });
    });
    assert.equal(report.result, 2);
    assert.ok(report.stdout.startsWith('# PasteShield Secret Leak Audit Report\n'));
    assert.ok(report.stdout.includes('| **CRITICAL** | `' + path.join(dir, 'app.env') + ':1` | `OPENAI_KEY` | `<OPENAI_KEY_1>` | `sk-p••••••••89` |'));
    assert.ok(!report.stdout.includes(F.OPENAI_KEY));

    var clean = h.writeTree(tmp('scan-pro-clean'), { 'a.txt': 'nothing' });
    var json = await withGumroad(function () {
      return h.captureOutput(function () { return cli.runScan(args(['scan', clean, '--license', KEYS.PRO, '--json'])); });
    });
    assert.equal(json.result, 0);
    var parsed = JSON.parse(json.stdout);
    assert.equal(parsed.allowed, true);
    assert.equal(parsed.findingsCount, 0);
  });
});

test.describe('pack', function () {
  test('needs files and a Pro license', async function () {
    var none = await h.captureOutput(function () { return cli.runPack(args(['pack'])); });
    assert.equal(none.result, 1);
    assert.equal(none.stderr, '[PasteShield] Error: `pack` requires one or more file paths.\n');
    var free = await h.captureOutput(function () { return cli.runPack(args(['pack', 'a.js'])); });
    assert.equal(free.result, 1);
    assert.equal(free.stderr,
      '[PasteShield Pro] Multi-File Sanitized AI Markdown Context Pack requires a valid Gumroad PasteShield Pro or CraftLeaf All-Access license key (`--license <KEY>` or `$PASTESHIELD_LICENSE`).\n' +
      'Get lifetime license ($9 one-time): ' + PRO_URL + '\n');
  });

  test('bundles files into one sanitized Markdown pack and can keep the vault', async function () {
    var dir = h.writeTree(tmp('pack'), {
      'config.ts': 'const k = "' + F.OPENAI_KEY + '";\n',
      'app.env': 'OPENAI_API_KEY=' + F.OPENAI_KEY + '\n'
    });
    var files = [path.join(dir, 'config.ts'), path.join(dir, 'app.env')];
    var vaultFile = path.join(dir, 'pack.vault.json');
    var res = await withGumroad(function () {
      return h.captureOutput(function () { return cli.runPack(args(['pack'].concat(files, ['--license', KEYS.ALL_ACCESS, '--vault', vaultFile]))); });
    });
    assert.equal(res.result, 0);
    assert.ok(res.stdout.startsWith('# PasteShield Sanitized AI Context Pack\n'));
    assert.ok(res.stdout.includes('```typescript\nconst k = "<OPENAI_KEY_1>";\n```'));
    assert.ok(res.stdout.includes('```dotenv\nOPENAI_API_KEY=<OPENAI_KEY_1>\n```'));
    assert.ok(!res.stdout.includes(F.OPENAI_KEY));
    var saved = Core.createVault();
    cli.loadVaultFromFile(saved, vaultFile);
    assert.equal(saved.restore('<OPENAI_KEY_1>').restoredText, F.OPENAI_KEY);

    var noVault = await withGumroad(function () {
      return h.captureOutput(function () { return cli.runPack(args(['pack', files[0], '--license', KEYS.PRO])); });
    });
    assert.equal(noVault.result, 0);
    assert.ok(noVault.stdout.includes('- **Files Bundled:** 1'));
  });
});
