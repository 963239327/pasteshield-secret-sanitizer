'use strict';
/**
 * PasteShield for OpenCode (#94). OpenCode runs plugins in its own process, so `pasteshield hook install --opencode`
 * writes one self-contained file (bundle()) into its plugins folder instead of a hook command:
 * - chat.message masks the secrets in a prompt before OpenCode stores it;
 * - tool.execute.after masks every tool's output, tool.execute.before puts the real values back into file edits
 *   (and shell commands with --restore-shell);
 * - experimental.chat.messages.transform masks what is still in the history (tool inputs after a restore, older
 *   messages) in the copy sent to the model;
 * - session.deleted drops the session's vault.
 * The vault is the same 0600 file per session that the hook command uses. This file must not require anything:
 * bundle() inlines it.
 */

var KEEP_KEYS = { filePath: true, path: true, file_path: true, type: true };
var WRITE_TOOLS = { write: true, edit: true, multiedit: true, patch: true, apply_patch: true };
var SHELL_TOOLS = { bash: true };
var HEADER = '// PasteShield for OpenCode: written by `pasteshield hook install --opencode`, removed by `pasteshield hook uninstall --opencode`.';

function mapStrings(value, fn, key) {
  if (typeof value === 'string') return KEEP_KEYS[key] ? value : fn(value);
  if (Array.isArray(value)) return value.map(function (item) { return mapStrings(item, fn, key); });
  if (value && typeof value === 'object') {
    var out = {};
    Object.keys(value).forEach(function (k) { out[k] = mapStrings(value[k], fn, k); });
    return out;
  }
  return value;
}

/**
 * The plugin's hooks. deps: { fs, path, agentDir, restoreShell }.
 */
function createHooks(Core, deps) {
  var fs = deps.fs;
  var path = deps.path;
  var vaults = {};

  function fileFor(sessionId) {
    return path.join(deps.agentDir, String(sessionId || 'default').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128) + '.json');
  }

  function vaultFor(sessionId) {
    var key = fileFor(sessionId);
    if (vaults[key]) return vaults[key];
    var vault = Core.createVault();
    if (fs.existsSync(key)) {
      var raw = JSON.parse(fs.readFileSync(key, 'utf8'));
      ['secretToToken', 'tokenToSecret', 'tokenMeta', 'categoryCounters'].forEach(function (k) {
        Object.assign(vault[k], raw[k]);
      });
    }
    vaults[key] = vault;
    return vault;
  }

  function save(sessionId, vault) {
    var file = fileFor(sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 448 });
    fs.writeFileSync(file, JSON.stringify({
      version: Core.VERSION,
      updatedAt: new Date().toISOString(),
      warning: 'LOCAL SECRET VAULT — DO NOT COMMIT TO GIT',
      secretToToken: vault.secretToToken,
      tokenToSecret: vault.tokenToSecret,
      tokenMeta: vault.tokenMeta,
      categoryCounters: vault.categoryCounters
    }, null, 2) + '\n', { mode: 384 });
  }

  /** Masks every string in value (paths aside); placeholder-shaped text keeps its number so no secret reuses it. */
  function mask(sessionId, value, command) {
    var vault = vaultFor(sessionId);
    var before = vault.size();
    var count = 0;
    var masked = mapStrings(value, function (s) {
      var re = /<([A-Z][A-Z0-9_]{1,40})_([1-9]\d*)>/g;
      var m;
      while ((m = re.exec(s)) !== null) {
        if (!vault.tokenToSecret[m[0]]) vault.categoryCounters[m[1]] = Math.max(vault.categoryCounters[m[1]] || 0, Number(m[2]));
      }
      var res = vault.sanitize(s, { command: command });
      count += res.totalRedactions;
      return res.sanitizedText;
    });
    if (vault.size() !== before) save(sessionId, vault);
    return { value: masked, count: count };
  }

  function maskTextParts(sessionId, parts) {
    (parts || []).forEach(function (part) {
      if (part && part.type === 'text' && typeof part.text === 'string') part.text = mask(sessionId, part.text).value;
    });
  }

  return {
    'chat.message': async function (input, output) {
      maskTextParts(input.sessionID, output.parts);
    },
    'tool.execute.after': async function (input, output) {
      if (typeof output.output !== 'string') return;
      var masked = mask(input.sessionID, output.output, (input.args || {}).command);
      if (!masked.count) return;
      output.output = masked.value + '\n\n[PasteShield masked ' + masked.count + ' secret' + (masked.count === 1 ? '' : 's') +
        ' in this output. Use the <NAME_N> placeholders as they are: file edits get the real values back automatically.]';
    },
    'tool.execute.before': async function (input, output) {
      if (!WRITE_TOOLS[input.tool] && !(SHELL_TOOLS[input.tool] && deps.restoreShell)) return;
      if (!output.args || typeof output.args !== 'object') return;
      var vault = vaultFor(input.sessionID);
      var restored = mapStrings(output.args, function (s) { return vault.restore(s).restoredText; });
      Object.keys(restored).forEach(function (k) { output.args[k] = restored[k]; });
    },
    'experimental.chat.messages.transform': async function (input, output) {
      (output.messages || []).forEach(function (message) {
        var sessionId = message.info && message.info.sessionID;
        maskTextParts(sessionId, message.parts);
        (message.parts || []).forEach(function (part) {
          if (!part || part.type !== 'tool' || !part.state) return;
          if (part.state.input) part.state.input = mask(sessionId, part.state.input).value;
          if (typeof part.state.output === 'string') part.state.output = mask(sessionId, part.state.output, (part.state.input || {}).command).value;
        });
      });
    },
    event: async function (input) {
      var event = input.event || {};
      if (event.type !== 'session.deleted') return;
      var file = fileFor(event.properties.info.id);
      delete vaults[file];
      fs.rmSync(file, { force: true });
    }
  };
}

/** The file OpenCode loads: the core and this module inlined, the plugin as its only export. */
function bundle(coreSource, pluginSource, restoreShell) {
  return HEADER + '\n' +
    "import fs from 'node:fs';\nimport os from 'node:os';\nimport path from 'node:path';\n\n" +
    'const PasteShieldCore = (function () {\n  const module = { exports: {} };\n' + coreSource + '\n  return module.exports;\n})();\n\n' +
    'const PasteShieldOpenCode = (function () {\n  const module = { exports: {} };\n' + pluginSource + '\n  return module.exports;\n})();\n\n' +
    'export const PasteShield = async () => PasteShieldOpenCode.createHooks(PasteShieldCore, {\n' +
    '  fs, path, restoreShell: ' + Boolean(restoreShell) + ',\n' +
    "  agentDir: process.env.PASTESHIELD_AGENT_DIR || path.join(os.homedir(), '.pasteshield', 'agent')\n});\n";
}

module.exports = { createHooks: createHooks, bundle: bundle, HEADER: HEADER, WRITE_TOOLS: WRITE_TOOLS };
