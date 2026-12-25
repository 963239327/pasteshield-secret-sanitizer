'use strict';

/**
 * Agent hooks from the editor (#134). The install itself is the CLI's `pasteshield hook install`, run in a visible
 * terminal, so there is one copy of the hook logic. This module only finds the agents, where the CLI writes for
 * each one (a test keeps the paths equal to `bin/pasteshield-hook.js`) and whether our entries are there.
 */
var path = require('path');

var AGENTS = [
  { id: 'claude', name: 'Claude Code' },
  { id: 'codex', name: 'Codex' },
  { id: 'cursor', name: 'Cursor' },
  { id: 'copilot', name: 'Copilot CLI' },
  { id: 'gemini', name: 'Gemini CLI' },
  { id: 'opencode', name: 'OpenCode' }
];
var OWN_COMMAND_RE = /\bpasteshield(?:@\S+)? hook (?:claude|cursor|copilot|gemini|codex)\b/;
var OPENCODE_HEADER = '// PasteShield for OpenCode: written by `pasteshield hook install --opencode`';

function codexHome(env) {
  return env.codexHome || path.join(env.home, '.codex');
}

function copilotHome(env) {
  return env.copilotHome || path.join(env.home, '.copilot');
}

function openCodeHome(env) {
  return path.join(env.xdgConfigHome || path.join(env.home, '.config'), 'opencode');
}

/** The agent's own folder: its being there means the agent is installed on this machine. */
function agentHome(id, env) {
  if (id === 'codex') return codexHome(env);
  if (id === 'copilot') return copilotHome(env);
  if (id === 'opencode') return openCodeHome(env);
  return path.join(env.home, '.' + id);
}

/** The file `pasteshield hook install --<id> [--project]` writes; `env.cwd` is the project root. */
function configPath(id, project, env) {
  var root = project ? env.cwd : env.home;
  if (id === 'claude') return path.join(root, '.claude', 'settings.json');
  if (id === 'gemini') return path.join(root, '.gemini', 'settings.json');
  if (id === 'copilot') return project ? path.join(root, '.github', 'hooks', 'pasteshield.json') : path.join(copilotHome(env), 'hooks', 'pasteshield.json');
  if (id === 'opencode') return path.join(project ? path.join(root, '.opencode') : openCodeHome(env), 'plugins', 'pasteshield.js');
  if (id === 'codex') return project ? path.join(root, '.codex', 'hooks.json') : path.join(codexHome(env), 'hooks.json');
  return path.join(root, '.cursor', 'hooks.json');
}

function hasOwnHooks(id, text) {
  if (typeof text !== 'string') return false;
  return id === 'opencode' ? text.indexOf(OPENCODE_HEADER) === 0 : OWN_COMMAND_RE.test(text);
}

/** Each agent: found (its folder exists), installed (our entries are in its config file) and that file. */
function status(env, project, exists, read) {
  return AGENTS.map(function (agent) {
    var file = configPath(agent.id, project, env);
    return {
      id: agent.id,
      name: agent.name,
      file: file,
      found: exists(agentHome(agent.id, env)),
      installed: hasOwnHooks(agent.id, read(file))
    };
  });
}

/** The CLI command for one agent, pinned to this release like the hooks a project config gets. */
function cliCommand(version, action, id, project) {
  return 'npx --yes pasteshield@' + version + ' hook ' + action + ' --' + id + (project ? ' --project' : '');
}

module.exports = {
  AGENTS: AGENTS,
  agentHome: agentHome,
  configPath: configPath,
  hasOwnHooks: hasOwnHooks,
  status: status,
  cliCommand: cliCommand
};
