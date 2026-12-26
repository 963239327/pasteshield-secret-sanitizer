'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var path = require('node:path');

var F = require('./helpers/fixtures');
var M = require('../vscode-extension/mcp-config');

var KEY = F.GITHUB_PAT;
var VSCODE = { client: 'VS Code', file: '/w/.vscode/mcp.json', format: 'json', fix: 'input' };
var CURSOR = { client: 'Cursor', file: '/h/.cursor/mcp.json', format: 'json', fix: 'env' };
var CODEX = { client: 'Codex', file: '/h/.codex/config.toml', format: 'toml', fix: null };

function files(env) {
  return M.candidateFiles(env).map(function (c) { return c.client + ' ' + c.scope + ' ' + c.file + ' ' + c.format + ' ' + c.fix; });
}

test('MCP configs (#133): every client\'s user and project file on macOS, Windows and Linux', function () {
  var mac = files({ home: '/h', platform: 'darwin', workspaceRoots: ['/w'] });
  assert.deepEqual(mac, [
    'VS Code user ' + path.join('/h/Library/Application Support/Code/User/mcp.json') + ' json input',
    'Cursor user /h/.cursor/mcp.json json env',
    'Windsurf user /h/.codeium/windsurf/mcp_config.json json null',
    'Claude Desktop user /h/Library/Application Support/Claude/claude_desktop_config.json json null',
    'Claude Code user /h/.claude.json json null',
    'Gemini CLI user /h/.gemini/settings.json json null',
    'Codex user /h/.codex/config.toml toml null',
    'VS Code workspace /w/.vscode/mcp.json json input',
    'Cursor workspace /w/.cursor/mcp.json json env',
    'VS Code workspace /w/.vscode/mcp.json.bak json null',
    'Cursor workspace /w/.cursor/mcp.json.bak json null',
    'Claude Code workspace /w/.mcp.json json null',
    'Gemini CLI workspace /w/.gemini/settings.json json null',
    'Codex workspace /w/.codex/config.toml toml null'
  ]);
  var win = M.candidateFiles({ home: '/h', platform: 'win32', appData: '/ad', codexHome: '/cx' });
  assert.equal(win[0].file, path.join('/ad/Code/User/mcp.json'));
  assert.equal(win[3].file, path.join('/ad/Claude/claude_desktop_config.json'));
  assert.equal(win[6].file, path.join('/cx/config.toml'));
  assert.equal(M.candidateFiles({ home: '/h', platform: 'win32' })[0].file, path.join('/h/AppData/Roaming/Code/User/mcp.json'));
  var linux = M.candidateFiles({ home: '/h', platform: 'linux', userDataDir: '/h/.config/Code/User' });
  assert.equal(linux[0].file, path.join('/h/.config/Code/User/mcp.json'));
  assert.equal(linux[3].file, path.join('/h/.config/Claude/claude_desktop_config.json'));
  assert.equal(linux.filter(function (c) { return c.client === 'VS Code'; }).length, 1, 'the profile and the default path are one file');
  var cursorProfile = M.candidateFiles({ home: '/h', platform: 'linux', userDataDir: '/h/.config/Cursor/User' });
  assert.equal(cursorProfile[0].file, path.join('/h/.config/Cursor/User/mcp.json'));
  assert.equal(cursorProfile[1].file, path.join('/h/.config/Code/User/mcp.json'));
  linux.forEach(function (c) { assert.ok(c.note.length > 20, c.client); });
  assert.equal(M.candidateFor('/w/./.vscode/mcp.json', M.candidateFiles({ home: '/h', platform: 'linux', workspaceRoots: ['/w'] })).client, 'VS Code');
  assert.equal(M.candidateFor('/w/package.json', linux), undefined);
});

test('MCP configs (#133): JSONC with comments, trailing commas and escapes parses; anything else is refused', function () {
  var root = M.parseJsonc('// top\n{ /* a */ "a": "x // not a comment", "b": [1, -2.5e3, true, false, null,], "c": "\\"q\\"", }\n');
  assert.deepEqual(root.props.map(function (p) { return p.key; }), ['a', 'b', 'c']);
  assert.equal(root.props[0].value.value, 'x // not a comment');
  assert.equal(root.props[1].value.items.length, 5);
  assert.equal(root.props[2].value.value, '"q"');
  ['{"a" 1}', '{"a": 1 "b": 2}', '{"a": tru}', '{} x', '{a: 1}', '["x\n"]'].forEach(function (bad) {
    assert.throws(function () { M.parseJsonc(bad); }, SyntaxError, bad);
  });
});

test('MCP configs (#133): values come from servers, mcpServers and Claude Code projects, with flags as context', function () {
  var text = JSON.stringify({
    servers: { a: { command: 'npx', args: ['-y', 'pkg', '--token', 'v1', 3], env: { K: 'v2', N: 1 }, headers: { H: 'v3' }, auth: { CLIENT_SECRET: 'v4' }, url: 'u' } },
    mcpServers: { b: { serverUrl: 's', httpUrl: 'h', http_headers: 'not a map', args: 'not a list' }, c: 'not a server' },
    projects: { '/p': { mcpServers: { d: { env: { D: 'v5' } } } }, '/q': {} }
  }, null, 2);
  var values = M.jsonValues(text).map(function (v) { return v.server + ' ' + v.field + ' [' + v.context + ']'; });
  assert.deepEqual(values, [
    'a env.K [K=v2]', 'a headers.H [H: v3]', 'a auth.CLIENT_SECRET [CLIENT_SECRET=v4]',
    'a args[0] [-y]', 'a args[1] [-y pkg]', 'a args[2] [--token]', 'a args[3] [--token v1]', 'a url [u]', 'a command [npx]',
    'b serverUrl [s]', 'b httpUrl [h]', 'd env.D [D=v5]'
  ]);
  assert.deepEqual(M.jsonValues('{"servers": [], "projects": []}'), []);
  assert.deepEqual(M.jsonValues('[]'), []);
});

test('MCP configs (#133): Codex config.toml tables, inline tables and multi-line args', function () {
  var toml = [
    '# codex', 'model = "x"',
    '[mcp_servers.github] # comment',
    'command = "npx"',
    'args = ["-y", "--token", "t1"]',
    'env = { GITHUB_TOKEN = "t2", "Q" = \'t3\' }',
    'http_headers = { Authorization = "Bearer t4" }',
    'startup_timeout_sec = 20',
    'not a pair',
    '[mcp_servers."my.srv".env]',
    'API_KEY = "t5\\u0041"',
    'BAD = "\\q"',
    'EMPTY = 1',
    '[mcp_servers.multi.http_headers]',
    'X = \'t6\'',
    '[mcp_servers.multi]',
    'args = [',
    '  "--key",',
    '  "t7" ]',
    'url = "https://x.io"',
    'args2 = [ "a",',
    '  "b"',
    ']',
    'after = "t8"',
    '[profiles.x]',
    'key = "ignored"',
    '[mcp_servers]',
    'key = "ignored too"'
  ].join('\n');
  assert.deepEqual(M.tomlValues(toml).map(function (v) { return v.server + ' ' + v.field + ' ' + v.line + ' [' + v.context + ']'; }), [
    'github command 3 [npx]', 'github args[0] 4 [-y]', 'github args[1] 4 [-y --token]', 'github args[2] 4 [--token t1]',
    'github env.GITHUB_TOKEN 5 [GITHUB_TOKEN=t2]', 'github env.Q 5 [Q=t3]', 'github http_headers.Authorization 6 [Authorization: Bearer t4]',
    'my.srv env.API_KEY 10 [API_KEY=t5A]', 'my.srv env.BAD 11 [BAD=\\q]',
    'multi http_headers.X 14 [X: t6]',
    'multi args[0] 17 [--key]', 'multi args[1] 18 [--key t7]', 'multi url 19 [https://x.io]',
    'multi args2[0] 20 [a]', 'multi args2[1] 21 [b]', 'multi after 23 [t8]'
  ]);
});

test('MCP configs (#133): literal keys are found and shown masked; variable references and plain values are not', function () {
  var text = '{\n  // comment\n  "servers": {\n    "gh": {\n      "command": "npx",\n      "args": ["--api-key", "' + F.OPENAI_KEY + '", "-y"],\n' +
    '      "env": { "GITHUB_TOKEN": "' + KEY + '", "DEBUG": "1", "A": "${input:a}", "B": "${env:B}", "C": "$C", "D": "" },\n' +
    '      "headers": { "Authorization": "Bearer ' + KEY + '", "X": "Bearer ${input:x}" },\n' +
    '      "url": "http://10.0.0.5:8080/mcp"\n    },\n  },\n}\n';
  var res = M.scanConfig(text, VSCODE, { redactInternalIps: false });
  assert.deepEqual(res.findings.map(function (f) { return f.server + ' ' + f.field + ' ' + f.line + ' ' + f.template; }), [
    'gh env.GITHUB_TOKEN 6 <GITHUB_TOKEN_1>', 'gh headers.Authorization 7 Bearer <GITHUB_TOKEN_1>', 'gh args[1] 5 <OPENAI_KEY_1>'
  ]);
  res.findings.forEach(function (f) {
    assert.equal(f.client, 'VS Code');
    assert.ok(f.categories.length > 0);
    assert.equal(JSON.stringify(f).indexOf(KEY), -1, 'no unmasked value');
    assert.equal(JSON.stringify(f).indexOf(F.OPENAI_KEY), -1, 'no unmasked value');
  });
  assert.equal(M.scanConfig('{"servers": {"a": {"args": ["' + KEY + '"]}}}', VSCODE, {}).findings[0].template, '<GITHUB_TOKEN_1>');
  var two = M.scanConfig('{"servers": {"a": {"args": ["' + KEY + ' ' + F.OPENAI_KEY + '"]}}}', VSCODE, {}).findings[0];
  assert.equal(two.template, null);
  // A secret in the flag before a value is reported for the flag, not the value after it.
  var flagged = M.scanConfig('{"servers": {"a": {"args": ["--key=' + KEY + '", "plain"]}}}', VSCODE, {}).findings;
  assert.deepEqual(flagged.map(function (f) { return f.field; }), ['args[0]']);
  var odd = M.scanConfig('{"servers": {"a": {"args": ["' + KEY + '", "' + F.OPENAI_KEY + '"]}}}', VSCODE, {}).findings;
  assert.equal(odd.length, 2);
  assert.deepEqual(M.scanConfig('{"servers": {}}', VSCODE, {}), { findings: [] });
  assert.match(M.scanConfig('{"servers": ', VSCODE, {}).error, /offset/);
  var codex = M.scanConfig('[mcp_servers.gh.env]\nGITHUB_TOKEN = "' + KEY + '"\n', CODEX, {}).findings;
  assert.equal(codex[0].field, 'env.GITHUB_TOKEN');
  assert.equal(codex[0].start, undefined);
});

test('MCP configs (#133): the VS Code fix moves keys to password inputs and keeps the file valid JSONC', function () {
  var text = '{\n  // keep me\n  "servers": {\n    "gh": {\n      "args": ["--api-key", "' + F.OPENAI_KEY + '"],\n' +
    '      "env": { "GITHUB_TOKEN": "' + KEY + '" },\n      "headers": { "Authorization": "Bearer ' + KEY + '" }\n    }\n  }\n}\n';
  var findings = M.scanConfig(text, VSCODE, {}).findings;
  var plan = M.planFix(text, VSCODE, findings);
  assert.deepEqual(plan.names, ['gh-args-1', 'gh-env-github-token', 'gh-headers-authorization']);
  assert.equal(plan.text.indexOf(KEY), -1);
  assert.equal(plan.text.indexOf(F.OPENAI_KEY), -1);
  assert.match(plan.text, /\/\/ keep me/);
  assert.match(plan.text, /"Authorization": "Bearer \$\{input:gh-headers-authorization\}"/);
  var fixed = JSON.parse(plan.text.replace('  // keep me\n', ''));
  assert.deepEqual(fixed.inputs[0], { type: 'promptString', id: 'gh-args-1', description: 'gh args[1] (moved here by PasteShield)', password: true });
  assert.deepEqual(M.scanConfig(plan.text, VSCODE, {}).findings, [], 'nothing left to fix');

  var withInputs = '{"inputs": [{"type": "promptString", "id": "gh-env-k"}, {"id": 3}], "servers": {"gh": {"env": {"K": "' + KEY + '"}}, "gh2": {"env": {"K": "' + KEY + '"}}}}';
  var p2 = M.planFix(withInputs, VSCODE, M.scanConfig(withInputs, VSCODE, {}).findings);
  assert.deepEqual(p2.names, ['gh-env-k-2', 'gh2-env-k']);
  assert.equal(JSON.parse(p2.text).inputs.length, 4);
  var empty = '{"inputs": [], "servers": {"gh": {"env": {"K": "' + KEY + '"}}}}';
  assert.equal(JSON.parse(M.planFix(empty, VSCODE, M.scanConfig(empty, VSCODE, {}).findings).text).inputs[0].id, 'gh-env-k');
  var whole = '{"servers": {"a": {"args": ["' + KEY + ' ' + F.OPENAI_KEY + '"]}}}';
  assert.deepEqual(JSON.parse(M.planFix(whole, VSCODE, M.scanConfig(whole, VSCODE, {}).findings).text).servers.a.args, ['${input:a-args-0}']);

  assert.equal(M.planFix('{"inputs": {}, "servers": {}}', VSCODE, []), null, 'an inputs value it cannot extend');
  var broken = { server: 'x', field: 'env.K', start: 1, end: 3, template: null };
  assert.equal(M.planFix('{"servers": {}}', VSCODE, [broken]), null, 'a fix that would not parse is refused');
});

test('MCP configs (#133): the Cursor fix moves keys to ${env:NAME} with shell-safe unique names', function () {
  var text = '{"mcpServers": {"gh": {"env": {"GITHUB_TOKEN": "' + KEY + '"}, "headers": {"Authorization": "Bearer ' + KEY + '"}},' +
    ' "gh2": {"env": {"GITHUB_TOKEN": "' + KEY + '"}}}}';
  var plan = M.planFix(text, CURSOR, M.scanConfig(text, CURSOR, {}).findings);
  assert.deepEqual(plan.names, ['GITHUB_TOKEN', 'GH_HEADERS_AUTHORIZATION', 'GITHUB_TOKEN_2']);
  var fixed = JSON.parse(plan.text);
  assert.equal(fixed.inputs, undefined);
  assert.equal(fixed.mcpServers.gh.headers.Authorization, 'Bearer ${env:GH_HEADERS_AUTHORIZATION}');
  assert.equal(fixed.mcpServers.gh2.env.GITHUB_TOKEN, '${env:GITHUB_TOKEN_2}');
});

test('MCP configs (#133): a key pasted into an env name still flags its value, without a template to keep', function () {
  var text = JSON.stringify({ mcpServers: { a: { env: { [KEY]: F.OPENAI_KEY } } } });
  var findings = M.scanConfig(text, CURSOR, {}).findings;
  assert.deepEqual(findings.map(function (f) { return [f.field.slice(0, 8), f.template]; }), [['env.ghp_', null]]);
});
