'use strict';

// End-to-end tests: the real `pasteshield` binary in a child process (fetch is the fake Gumroad API via
// --require test/helpers/preload-offline.js, so nothing leaves the machine).

var test = require('node:test');
var assert = require('node:assert/strict');
var childProcess = require('node:child_process');
var fs = require('node:fs');
var path = require('node:path');

var h = require('./helpers/harness');
var F = require('./helpers/fixtures');
var gumroadFake = require('./helpers/fake-gumroad');
var PasteShieldCore = require('../sanitizer-core');

var KEYS = gumroadFake.KEYS;
var SCRATCH = h.scratchDir('e2e');
var PKG = JSON.parse(fs.readFileSync(path.join(h.ROOT, 'package.json'), 'utf8'));

var RAW = [
  'OPENAI_API_KEY=sk-proj-EXAMPLE000000000000000000000002',
  'DATABASE_URL="postgres://admin:S3cr3tPass!@192.168.10.25:5432/app"',
  'GITHUB_TOKEN=ghp_EXAMPLE00000000000000000000000002',
  'CONTACT=devops@example-corp.io'
].join('\n');

test('core library round trip: four secrets redacted and restored losslessly', function () {
  var vault = PasteShieldCore.createVault();
  var san = vault.sanitize(RAW);
  assert.equal(san.changed, true);
  assert.equal(san.totalRedactions, 4);
  assert.ok(san.sanitizedText.indexOf('sk-proj-') === -1, 'OpenAI key must be redacted');
  assert.ok(san.sanitizedText.indexOf('S3cr3tPass!') === -1, 'DB password must be redacted');
  assert.ok(san.sanitizedText.indexOf('<OPENAI_KEY_1>') !== -1);
  assert.ok(san.sanitizedText.indexOf('<DB_URI_1>') !== -1);
  assert.equal(vault.restore(san.sanitizedText).restoredText, RAW, 'Exact lossless bidirectional restoration');
});

test('CLI sanitize -> vault -> restore round trip through stdin/stdout', function () {
  var expected = PasteShieldCore.createVault().sanitize(RAW).sanitizedText;
  var vaultFile = path.join(SCRATCH, 'session.vault.json');
  var sanitized = h.runCli(['sanitize', '--vault', vaultFile, '--quiet'], { input: RAW });
  assert.equal(sanitized.status, 0);
  assert.equal(sanitized.stdout, expected);

  var aiRefactor = 'const cfg = { key: "<OPENAI_KEY_1>", db: "<DB_URI_1>" };\n';
  var restored = h.runCli(['restore', '--vault', vaultFile, '--quiet'], { input: aiRefactor });
  assert.equal(restored.status, 0);
  assert.ok(restored.stdout.indexOf('sk-proj-EXAMPLE000000000000000000000002') !== -1);
  assert.ok(restored.stdout.indexOf('postgres://admin:S3cr3tPass!@192.168.10.25:5432/app') !== -1);
});

test('CLI output to a pipe is not cut at 64 KB (#26)', function () {
  var lines = [];
  for (var i = 0; i < 3000; i++) lines.push('line ' + i + ' ordinary log text with some padding to make it long');
  lines[2900] = 'GITHUB_TOKEN=ghp_EXAMPLE00000000000000000000000002';
  var big = lines.join('\n') + '\n';
  var vaultFile = path.join(SCRATCH, 'big.vault.json');
  var sanitized = h.runCli(['sanitize', '--vault', vaultFile, '--quiet'], { input: big });
  assert.equal(sanitized.status, 0);
  assert.ok(big.length > 150000);
  assert.equal(sanitized.stdout, big.replace('ghp_EXAMPLE00000000000000000000000002', '<GITHUB_TOKEN_1>'));

  var json = h.runCli(['sanitize', '--json', '--quiet'], { input: big });
  assert.equal(JSON.parse(json.stdout).totalRedactions, 1);

  var restored = h.runCli(['restore', '--vault', vaultFile, '--quiet'], { input: sanitized.stdout });
  assert.equal(restored.stdout, big);
});

test('CLI demo command succeeds cleanly', function () {
  var demo = h.runCli(['demo']);
  assert.equal(demo.status, 0);
  assert.ok(demo.stdout.indexOf('1-CLICK LOCAL RESTORATION') !== -1);
});

test('Issue #23/#24: package.json bin matches the package name for npx auto-resolution', function () {
  assert.equal(PKG.bin[PKG.name], './bin/pasteshield-cli.js', 'bin[pkg.name] must resolve for npx github:... --mcp');
});

test('Issue #24: CLI --license awaits Gumroad verification and unlocks Pro domain rules', function () {
  var pro = h.runCli(['sanitize', '--domain', 'corp.acme.internal', '--license', KEYS.PRO, '--quiet'], {
    input: 'ENDPOINT=https://payments.corp.acme.internal/v1'
  });
  assert.equal(pro.status, 0);
  assert.equal(pro.stdout.trim(), 'ENDPOINT=https://<COMPANY_DOMAIN_1>/v1');

  var free = h.runCli(['sanitize', '--domain', 'corp.acme.internal', '--license', KEYS.UNKNOWN], {
    input: 'ENDPOINT=https://payments.corp.acme.internal/v1'
  });
  assert.equal(free.stdout, 'ENDPOINT=https://payments.corp.acme.internal/v1');
  assert.ok(free.stderr.includes('Gumroad license verification failed (invalid). Continuing in Free tier.'));
});

test('Issue #24/#33: MCP server ($PASTESHIELD_LICENSE) activates Pro for sanitize_snippet and audit_workspace_secrets', function () {
  var auditDir = path.join(SCRATCH, 'audit-target');
  fs.mkdirSync(auditDir, { recursive: true });
  fs.writeFileSync(path.join(auditDir, 'deploy.yaml'), 'ingress: https://billing.corp.acme.internal/settle\nticket: FINOPS-4096\n', 'utf8');

  var res = h.runCli(['--mcp'], {
    env: { PASTESHIELD_LICENSE: KEYS.PRO, PASTESHIELD_WORKSPACE_ROOT: SCRATCH },
    input: [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'sanitize_snippet', arguments: { text: 'HOST=api.corp.acme.internal', companyDomains: ['corp.acme.internal'] } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'audit_workspace_secrets', arguments: { targetPath: auditDir, companyDomains: ['corp.acme.internal'], customPatterns: ['CORP_TICKET::FINOPS-\\d{4}'] } } }
    ].map(function (m) { return JSON.stringify(m); }).join('\n') + '\n'
  });
  var lines = res.stdout.trim().split('\n').map(function (l) { return JSON.parse(l); });
  assert.equal(lines[0].result.serverInfo.version, PKG.version);

  var sanitized = JSON.parse(lines[1].result.content[0].text);
  assert.equal(sanitized.proActive, true, 'MCP server awaits Gumroad verify and activates Pro');
  assert.match(sanitized.sanitizedText, /^HOST=<COMPANY_DOMAIN_\d{6}>$/);

  var audit = JSON.parse(lines[2].result.content[0].text);
  assert.equal(audit.proActive, true);
  var categories = audit.findings.map(function (f) { return f.category; });
  assert.ok(categories.indexOf('COMPANY_DOMAIN') !== -1, 'audit_workspace_secrets detects Pro COMPANY_DOMAIN');
  assert.ok(categories.indexOf('CORP_TICKET') !== -1, 'audit_workspace_secrets detects Pro customPatterns');
  assert.ok(Boolean(audit.findings[0].maskedPreview), 'audit_workspace_secrets populates maskedPreview');
});

test('Issue #57: init-policy writes .pasteshield.json and sanitize --policy applies its custom patterns', function () {
  var policyPath = path.join(SCRATCH, '.pasteshield.json');
  var init = h.runCli(['init-policy', '--policy', policyPath, '--no-editor-recommendation']);
  assert.equal(init.status, 0);
  assert.ok(fs.existsSync(policyPath), 'init-policy wrote .pasteshield.json');
  var res = h.runCli(['sanitize', '--policy', policyPath, '--license', KEYS.PRO, '--quiet'], { input: 'TICKET=SEC-ABCD1234EFGH5678' });
  assert.equal(res.stdout.trim(), 'TICKET=<INTERNAL_TICKET_TOKEN_1>');
});

test('--version prints the package version; --help and no arguments print usage', function () {
  ['--version', '-v'].forEach(function (flag) {
    var res = h.runCli([flag]);
    assert.equal(res.status, 0);
    assert.equal(res.stdout, PKG.version + '\n');
  });
  [['--help'], []].forEach(function (argv) {
    var res = h.runCli(argv);
    assert.equal(res.status, 0);
    assert.ok(res.stdout.startsWith('PasteShield v' + PKG.version + ' — Redact API Keys & .env Secrets for AI (reversible, offline)\n\nUSAGE:\n'));
    assert.ok(res.stdout.includes('  pasteshield --mcp'));
  });
});

test('--help and demo send editor users to the Marketplace and Open VSX, never to a .vsix (#144)', function () {
  var market = 'https://marketplace.visualstudio.com/items?itemName=craftleaf-studio.pasteshield-ai-secret-sanitizer';
  var openVsx = 'https://open-vsx.org/extension/craftleaf-studio/pasteshield-ai-secret-sanitizer';
  [['--help'], ['demo']].forEach(function (argv) {
    var out = h.runCli(argv).stdout;
    assert.ok(out.includes(market + '\n'), argv[0]);
    assert.ok(out.includes(openVsx + '\n'), argv[0]);
    assert.ok(out.includes('code --install-extension craftleaf-studio.pasteshield-ai-secret-sanitizer\n'), argv[0]);
    assert.doesNotMatch(out, /\.vsix|releases\/download/i, argv[0]);
  });
});

test('an unknown command prints usage and exits 1', function () {
  var res = h.runCli(['frobnicate']);
  assert.equal(res.status, 1);
  assert.equal(res.stderr, '[PasteShield] Unknown command: frobnicate\n\n');
  assert.ok(res.stdout.includes('USAGE:'));
});

test('a failing command reports a fatal error and exits 1', function () {
  var res = h.runCli(['sanitize', path.join(SCRATCH, 'no-such-input.txt')]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /^\[PasteShield\] Fatal error: ENOENT: no such file or directory/);
});

test('scan without paths scans the working directory and exits 2 on findings', function () {
  var dir = h.writeTree(fs.mkdtempSync(path.join(SCRATCH, 'cwd-')), { 'owners.txt': 'owner devops@example-corp.io\n' });
  var res = h.runCli(['scan'], { cwd: dir });
  assert.equal(res.status, 2);
  assert.ok(res.stdout.includes('  [MEDIUM] owners.txt:1  EMAIL -> <EMAIL_1> (de••••••••io)'));
});

test('scan reports PGP and PuTTY private keys and exits 2 (#157)', function () {
  var dir = h.writeTree(fs.mkdtempSync(path.join(SCRATCH, 'keys-')), { 'pgp.asc': 'owner devops@example-corp.io\n' + F.PGP + '\n', 'deploy.ppk': F.PPK + '\n' });
  var res = h.runCli(['scan', path.join(dir, 'pgp.asc'), path.join(dir, 'deploy.ppk')]);
  assert.equal(res.status, 2);
  assert.match(res.stdout, /pgp\.asc:1 +EMAIL -> <EMAIL_1>/);
  assert.match(res.stdout, /pgp\.asc:2 +PRIVATE_KEY_BLOCK -> <PRIVATE_KEY_BLOCK_\d+> \(-----BEGIN PGP PRIVATE … \[REDACTED BLOCK\]\)/);
  assert.match(res.stdout, /FOUND 3 potential/);
  assert.match(res.stdout, /deploy\.ppk:\d+ +PRIVATE_KEY_BLOCK -> <PRIVATE_KEY_BLOCK_\d+> \(Private-Lines: 1 … \[REDACTED BLOCK\]\)/);
  assert.doesNotMatch(res.stdout, /privKEY|pgpKEY/);
});

test('scan reports a secret in an Android build field (#221)', function () {
  var file = path.join(fs.mkdtempSync(path.join(SCRATCH, 'gradle-')), 'build.gradle');
  fs.writeFileSync(file, 'buildConfigField "String", "API_KEY", "\\"' + 'Tr0ub4dor-' + 'Horse81' + '\\""\n');
  var res = h.runCli(['scan', file]);
  assert.match(res.stdout, /build\.gradle:1 {2}ENV_SECRET/);
  assert.equal(res.status, 2);
});

test('scan reports the passwords in unattended-install and server files at their own line (#222)', function () {
  var P = 'Abcd3fgh!' + 'Jklm92';
  var dir = h.writeTree(fs.mkdtempSync(path.join(SCRATCH, 'install-')), {
    'unattend.xml': '<AdministratorPassword>\n  <Value>' + P + '</Value>\n</AdministratorPassword>\n', 'ks.cfg': 'rootpw ' + P + '\n', 'preseed.cfg': 'd-i passwd/root-password password ' + P + '\n',
    'user-data': 'chpasswd:\n  list: |\n    root:' + P + '\n', 'haproxy.cfg': 'stats auth admin:' + P + '\n'
  });
  var res = h.runCli(['scan', dir]);
  ['unattend\\.xml:2', 'ks\\.cfg:1', 'preseed\\.cfg:1', 'user-data:3', 'haproxy\\.cfg:1'].forEach(function (at) { assert.match(res.stdout, new RegExp(at + ' {2}(?:ENV_SECRET|CLI_PASSWORD)')); });
  assert.equal(res.status, 2);
});

test('UTF-16 files (Windows PowerShell `>`) are masked, restored and scanned in their own encoding (#220)', function () {
  var text = 'NAME=app\r\nDB_PASSWORD=' + 'Abcd3fgh!' + 'Jklm92\r\n';
  var le = Buffer.from('\ufeff' + text, 'utf16le');
  var cases = {
    'le.env': le, 'be.env': Buffer.from(le).swap16(), 'bare.env': le.subarray(2), 'bare-be.env': Buffer.from(le).swap16().subarray(2),
    'mark.env': Buffer.from('\ufeffDB_PASSWORD=' + 'Abcd3fgh!' + 'Jklm92\n')
  };
  Object.keys(cases).forEach(function (name) {
    var file = path.join(SCRATCH, name);
    var vault = path.join(SCRATCH, name + '.vault.json');
    fs.writeFileSync(file, cases[name]);
    var scan = h.runCli(['scan', file]);
    assert.equal(scan.status, 2, name);
    assert.match(scan.stdout, name === 'mark.env' ? /:1 {2}ENV_SECRET/ : /:2 {2}ENV_SECRET/);
    var masked = childProcess.spawnSync(process.execPath, [h.CLI_PATH, 'sanitize', file, '--vault', vault, '--quiet']).stdout;
    var encoded = Buffer.from((/^bare/.test(name) ? '' : '\ufeff') + (name === 'mark.env' ? '' : 'NAME=app\r\n') + 'DB_PASSWORD=<ENV_SECRET_1>' + (name === 'mark.env' ? '\n' : '\r\n'),
      name === 'mark.env' ? 'utf8' : 'utf16le');
    assert.deepEqual(masked, /be\.env$/.test(name) ? encoded.swap16() : encoded, name);
    fs.writeFileSync(file, masked);
    assert.deepEqual(childProcess.spawnSync(process.execPath, [h.CLI_PATH, 'restore', file, '--vault', vault, '--quiet']).stdout, cases[name], name);
  });
});

test('a secret added in UTF-16 to a UTF-8 file is found, and the masked file is UTF-8 throughout (#224)', function () {
  var file = path.join(SCRATCH, 'appended.env');
  fs.writeFileSync(file, Buffer.concat([Buffer.from('NAME=app\n'), Buffer.from('DB_PASSWORD=' + 'Abcd3fgh!' + 'Jklm92\r\n', 'utf16le')]));
  var scan = h.runCli(['scan', file]);
  assert.equal(scan.status, 2);
  assert.match(scan.stdout, /:2 {2}ENV_SECRET/);
  assert.equal(h.runCli(['sanitize', file, '--vault', file + '.vault.json', '--quiet']).stdout, 'NAME=app\nDB_PASSWORD=<ENV_SECRET_1>\r\n');
});

test('what cannot be read as text is never called clean or "Redacted 0" (#220)', function () {
  var dir = h.writeTree(path.join(SCRATCH, 'not-text'), { 'a.txt': 'x\n', 'logo.png': h.BINARY_HEAD, 'app.env': h.BINARY_HEAD });
  var scan = h.runCli(['scan', dir]);
  assert.match(scan.stdout, /Status: INCOMPLETE/);
  assert.match(scan.stdout, /Not read: 1 \(.*app\.env: not readable as text\)/);
  ['sanitize', 'restore'].forEach(function (command) {
    fs.writeFileSync(path.join(SCRATCH, 'empty.vault.json'), '{}');
    var res = h.runCli([command, path.join(dir, 'app.env'), '--vault', path.join(SCRATCH, 'empty.vault.json')]);
    assert.equal(res.status, 1, command);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /app\.env is not text PasteShield can read/);
  });
  fs.writeFileSync(path.join(dir, 'environ'), 'HOME=/root\0DB_PASSWORD=' + 'Abcd3fgh!' + 'Jklm92\0SHELL=/bin/sh\0');
  assert.match(h.runCli(['scan', path.join(dir, 'environ')]).stdout, /environ:1 {2}ENV_SECRET/);
});

test('pre-commit stops when git fails (#219); pack without a license exits 1', function () {
  var preCommit = h.runCli(['pre-commit'], { cwd: SCRATCH, env: { GIT_DIR: path.join(SCRATCH, 'not-a-git-dir') } });
  assert.equal(preCommit.status, 1);
  assert.match(preCommit.stderr, /^\[PasteShield\] Commit stopped: the staged diff could not be read \(/);
  var pack = h.runCli(['pack', 'README.md']);
  assert.equal(pack.status, 1);
  assert.ok(pack.stderr.includes('requires a valid Gumroad PasteShield Pro or CraftLeaf All-Access license key'));
});
