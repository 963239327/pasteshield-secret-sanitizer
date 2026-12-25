'use strict';

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');

var h = require('./helpers/harness');
var hook = require('../bin/pasteshield-hook');
var A = require('../vscode-extension/agent-hooks');

var IDS = ['claude', 'codex', 'cursor', 'copilot', 'gemini', 'opencode'];

function read(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

test('agent hooks (#134): the editor names the same file as `pasteshield hook install` for every agent and scope', async function () {
  var home = h.scratchDir('agents-paths');
  var cases = [
    { CODEX_HOME: undefined, COPILOT_HOME: undefined, XDG_CONFIG_HOME: undefined },
    { CODEX_HOME: path.join(home, 'cx'), COPILOT_HOME: path.join(home, 'cp'), XDG_CONFIG_HOME: path.join(home, 'xdg') }
  ];
  for (var i = 0; i < cases.length; i++) {
    var vars = Object.assign({ HOME: home, USERPROFILE: home }, cases[i]);
    await h.withEnv(vars, function () {
      var env = { home: home, cwd: process.cwd(), codexHome: vars.CODEX_HOME, copilotHome: vars.COPILOT_HOME, xdgConfigHome: vars.XDG_CONFIG_HOME };
      IDS.forEach(function (id) {
        [false, true].forEach(function (project) {
          assert.equal(A.configPath(id, project, env), hook.configPath(id, project), id + (project ? ' --project' : ''));
        });
      });
    });
  }
  assert.deepEqual(A.AGENTS.map(function (a) { return a.id; }), IDS);
});

test('agent hooks (#134): status reads what the CLI installs and removes, keeping the user\'s own hooks', async function () {
  var home = h.scratchDir('agents-status');
  h.writeTree(home, {
    '.claude/settings.json': JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-own-guard' }] }] } }),
    '.codex/.keep': '',
    '.config/opencode/.keep': ''
  });
  var env = { home: home, cwd: home };
  await h.withEnv({ HOME: home, USERPROFILE: home, CODEX_HOME: undefined, COPILOT_HOME: undefined, XDG_CONFIG_HOME: undefined }, async function () {
    function states() {
      return A.status(env, false, fs.existsSync, read).map(function (s) { return s.id + ':' + (s.found ? 'found' : '-') + (s.installed ? ',installed' : ''); });
    }
    assert.deepEqual(states(), ['claude:found', 'codex:found', 'cursor:-', 'copilot:-', 'gemini:-', 'opencode:found']);
    await h.captureOutput(function () {
      IDS.forEach(function (id) { assert.equal(hook.runHook({ positionals: ['install', '--' + id] }), 0, id); });
    });
    assert.deepEqual(states(), ['claude:found,installed', 'codex:found,installed', 'cursor:found,installed', 'copilot:found,installed',
      'gemini:found,installed', 'opencode:found,installed']);
    assert.match(read(path.join(home, '.claude', 'settings.json')), /my-own-guard/);
    await h.captureOutput(function () {
      IDS.forEach(function (id) { assert.equal(hook.runHook({ positionals: ['uninstall', '--' + id] }), 0, id); });
    });
    assert.deepEqual(states().filter(function (s) { return /installed/.test(s); }), []);
    assert.match(read(path.join(home, '.claude', 'settings.json')), /my-own-guard/);
  });
  assert.equal(A.hasOwnHooks('opencode', '// my plugin'), false);
  assert.equal(A.cliCommand('1.2.3', 'install', 'codex', true), 'npx --yes pasteshield@1.2.3 hook install --codex --project');
  assert.equal(A.cliCommand('1.2.3', 'uninstall', 'claude', false), 'npx --yes pasteshield@1.2.3 hook uninstall --claude');
});
