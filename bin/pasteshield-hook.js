'use strict';
/**
 * PasteShield agent hooks for Claude Code and Cursor (#64).
 *
 *   pasteshield hook claude [--restore-shell]   handle one Claude Code hook event (JSON on stdin)
 *   pasteshield hook cursor                     handle one Cursor hook event (JSON on stdin)
 *   pasteshield hook install   --claude|--cursor [--project] [--restore-shell]
 *   pasteshield hook uninstall --claude|--cursor [--project]
 *
 * Claude Code: tool output is masked before the model sees it (PostToolUse → updatedToolOutput), placeholders
 * in file edits get their real values back before the edit runs (PreToolUse → updatedInput), prompts with
 * secrets are stopped with a masked copy to resend (UserPromptSubmit), and the session vault is deleted at
 * SessionEnd. Cursor: prompts with secrets are stopped (beforeSubmitPrompt) and reads of files with secrets
 * are denied (beforeReadFile); Cursor cannot replace the output of its built-in tools.
 */

var fs = require('fs');
var os = require('os');
var path = require('path');
var PasteShieldCore = require('../sanitizer-core');
var cli = require('./pasteshield-cli');

var HOSTS = ['claude', 'cursor'];
var OWN_COMMAND_RE = /\bpasteshield(?:@\S+)? hook (?:claude|cursor)\b/;
// Strings under these keys are paths, names or enums: masking them would break the tool's output shape.
var KEEP_KEYS = { file_path: true, filePath: true, notebook_path: true, path: true, filenames: true, type: true };
var WRITE_TOOLS = { Edit: true, MultiEdit: true, Write: true, NotebookEdit: true };
var CLAUDE_MASK_MATCHER = 'Read|Bash|Grep|Edit|MultiEdit|Write|NotebookEdit|WebFetch|mcp__.*';
var CLAUDE_RESTORE_MATCHER = 'Edit|MultiEdit|Write|NotebookEdit';
var VAULT_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
var LOCK_STALE_MS = 4000;
var LOCK_WAIT_MS = 8000;

function agentDir() {
  return process.env.PASTESHIELD_AGENT_DIR || path.join(os.homedir(), '.pasteshield', 'agent');
}

function vaultFileFor(sessionId) {
  var safe = String(sessionId || 'default').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128);
  return path.join(agentDir(), safe + '.json');
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function lockAge(lockPath) {
  try {
    return Date.now() - fs.statSync(lockPath).mtimeMs;
  } catch (_e) {
    return 0;
  }
}

/** Parallel tool calls run hooks at the same time: one at a time per vault, or two secrets could share a placeholder. */
function withLock(file, fn, waitMs) {
  var lock = file + '.lock';
  var deadline = Date.now() + (waitMs === undefined ? LOCK_WAIT_MS : waitMs);
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (lockAge(lock) > LOCK_STALE_MS) {
        fs.rmSync(lock, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error('vault is locked: ' + lock);
      sleep(20);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

/** Placeholder-shaped text already in the input keeps its number, so a real secret never gets the same one. */
function reserveLiteralPlaceholders(vault, text) {
  var re = /<([A-Z][A-Z0-9_]{1,40})_([1-9]\d*)>/g;
  var m;
  while ((m = re.exec(text)) !== null) {
    if (vault.tokenToSecret[m[0]]) continue;
    vault.categoryCounters[m[1]] = Math.max(vault.categoryCounters[m[1]] || 0, Number(m[2]));
  }
}

function mapStrings(value, fn, key) {
  if (typeof value === 'string') return KEEP_KEYS[key] ? value : fn(value);
  if (Array.isArray(value)) {
    return value.map(function (item) { return mapStrings(item, fn, key); });
  }
  if (value && typeof value === 'object') {
    var out = {};
    Object.keys(value).forEach(function (k) { out[k] = mapStrings(value[k], fn, k); });
    return out;
  }
  return value;
}

function sanitizeOptions(opts) {
  return {
    redactEmails: opts.redactEmails,
    redactInternalIps: opts.redactInternalIps,
    entropyDetection: opts.entropyDetection,
    companyDomains: opts.companyDomains,
    customPatterns: opts.customPatterns
  };
}

/** Runs fn(vault) on the session's saved vault; saves it (0600) when fn added a placeholder. */
function withSessionVault(sessionId, fn) {
  var file = vaultFileFor(sessionId);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return withLock(file, function () {
    var vault = PasteShieldCore.createVault();
    cli.loadVaultFromFile(vault, file);
    var before = vault.size();
    var result = fn(vault);
    if (vault.size() !== before) cli.saveVaultToFile(vault, file);
    return result;
  });
}

function maskValue(vault, value, opts) {
  var count = 0;
  var categories = {};
  var masked = mapStrings(value, function (s) {
    reserveLiteralPlaceholders(vault, s);
    var res = vault.sanitize(s, sanitizeOptions(opts));
    count += res.totalRedactions;
    Object.keys(res.countsByCategory).forEach(function (c) { categories[c] = true; });
    return res.sanitizedText;
  });
  return { value: masked, count: count, categories: Object.keys(categories) };
}

function describe(count, categories) {
  return count + ' secret' + (count === 1 ? '' : 's') + ' (' + categories.join(', ') + ')';
}

function claudePostToolUse(event, opts) {
  var masked = withSessionVault(event.session_id, function (vault) {
    return maskValue(vault, event.tool_response, opts);
  });
  if (!masked.count) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      updatedToolOutput: masked.value,
      additionalContext: 'PasteShield masked ' + describe(masked.count, masked.categories) + ' in this tool output. ' +
        'Use the <NAME_N> placeholders as they are: file edits get the real values back automatically.'
    }
  };
}

function claudePreToolUse(event, opts) {
  var isShell = event.tool_name === 'Bash';
  if (!WRITE_TOOLS[event.tool_name] && !(isShell && opts.restoreShell)) return null;
  var file = vaultFileFor(event.session_id);
  if (!fs.existsSync(file)) return null;
  var vault = PasteShieldCore.createVault();
  cli.loadVaultFromFile(vault, file);
  var restored = 0;
  var unresolved = {};
  var input = mapStrings(event.tool_input, function (s) {
    var r = vault.restore(s);
    restored += r.restoredCount;
    r.unresolvedPlaceholders.forEach(function (p) { unresolved[p] = true; });
    return r.restoredText;
  });
  var missing = Object.keys(unresolved);
  if (!restored && !missing.length) return null;
  var out = { hookEventName: 'PreToolUse' };
  if (restored) out.updatedInput = input;
  if (missing.length) {
    out.additionalContext = 'PasteShield has no saved value for ' + missing.join(', ') + ' in this session; ' +
      'they are written as they are.';
  }
  return { hookSpecificOutput: out };
}

function claudeUserPromptSubmit(event, opts) {
  var masked = withSessionVault(event.session_id, function (vault) {
    return maskValue(vault, String(event.prompt || ''), opts);
  });
  if (!masked.count) return null;
  return {
    decision: 'block',
    reason: 'PasteShield stopped this prompt: it contains ' + describe(masked.count, masked.categories) + '. ' +
      'Send this masked copy instead; edits that use its placeholders get the real values back:\n\n' + masked.value,
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true }
  };
}

function pruneOldVaults(now) {
  var dir = agentDir();
  var names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  names.forEach(function (name) {
    var p = path.join(dir, name);
    if (/\.json$/.test(name) && now - fs.statSync(p).mtimeMs > VAULT_MAX_AGE_MS) fs.rmSync(p, { force: true });
  });
}

function claudeSessionEnd(event) {
  fs.rmSync(vaultFileFor(event.session_id), { force: true });
  pruneOldVaults(Date.now());
  return null;
}

function handleClaude(event, opts) {
  var name = event.hook_event_name;
  if (name === 'PostToolUse') return claudePostToolUse(event, opts);
  if (name === 'PreToolUse') return claudePreToolUse(event, opts);
  if (name === 'UserPromptSubmit') return claudeUserPromptSubmit(event, opts);
  if (name === 'SessionEnd') return claudeSessionEnd(event);
  return null;
}

function maskOnce(text, opts) {
  var vault = PasteShieldCore.createVault();
  return maskValue(vault, String(text || ''), opts);
}

function handleCursor(event, opts) {
  var name = event.hook_event_name;
  if (name === 'beforeSubmitPrompt') {
    var prompt = maskOnce(event.prompt, opts);
    if (!prompt.count) return { continue: true };
    return {
      continue: false,
      user_message: 'PasteShield stopped this prompt: it contains ' + describe(prompt.count, prompt.categories) +
        '. Send this masked copy instead:\n\n' + prompt.value
    };
  }
  if (name === 'beforeReadFile') {
    var file = maskOnce(event.content, opts);
    if (!file.count) return { permission: 'allow' };
    return {
      permission: 'deny',
      user_message: 'PasteShield kept ' + path.basename(String(event.file_path || 'this file')) + ' from the agent: it contains ' +
        describe(file.count, file.categories) + '. Share a masked copy with `pasteshield sanitize` instead.'
    };
  }
  return passThrough(event);
}

/** The answer that changes nothing, in the shape the asking host expects. */
function passThrough(event) {
  var name = String(event.hook_event_name || '');
  if (!isCursorEvent(event)) return null;
  if (name === 'beforeSubmitPrompt') return { continue: true };
  if (/^(preToolUse|beforeReadFile|beforeTabFileRead|beforeShellExecution|beforeMCPExecution|subagentStart)$/.test(name)) {
    return { permission: 'allow' };
  }
  return {};
}

/** Cursor sends camelCase event names and its version; Claude Code sends PascalCase names. */
function isCursorEvent(event) {
  return typeof event.cursor_version === 'string' || /^[a-z]/.test(String(event.hook_event_name || ''));
}

/**
 * Answers one hook event. `host` is the config the command was installed from: Cursor also runs the hooks in
 * Claude Code's settings, so a `claude` entry answers Cursor events with a pass-through (no double blocking).
 */
function handleHookEvent(event, opts) {
  var fromCursor = isCursorEvent(event);
  var host = opts.host || (fromCursor ? 'cursor' : 'claude');
  if ((host === 'cursor') !== fromCursor) return passThrough(event);
  return host === 'cursor' ? handleCursor(event, opts) : handleClaude(event, opts);
}

function hookFlags(positionals) {
  var flags = { action: '', host: '', project: false, restoreShell: false };
  positionals.forEach(function (arg) {
    if (arg === 'install' || arg === 'uninstall') flags.action = arg;
    else if (arg === 'claude' || arg === 'cursor') flags.host = arg;
    else if (arg === '--claude' || arg === '--cursor') flags.host = arg.slice(2);
    else if (arg === '--project') flags.project = true;
    else if (arg === '--restore-shell') flags.restoreShell = true;
  });
  return flags;
}

function onPath(binary) {
  var dirs = String(process.env.PATH || '').split(path.delimiter);
  return dirs.some(function (dir) { return dir && fs.existsSync(path.join(dir, binary)); });
}

/** Project configs are shared with the team, so they pin the release; a user config prefers the global binary. */
function hookCommand(host, flags) {
  var base = !flags.project && onPath('pasteshield') ? 'pasteshield' : cli.pinnedCliCommand();
  return base + ' hook ' + host + (flags.restoreShell ? ' --restore-shell' : '');
}

function configPath(host, project) {
  var root = project ? process.cwd() : os.homedir();
  return host === 'claude'
    ? path.join(root, '.claude', 'settings.json')
    : path.join(root, '.cursor', 'hooks.json');
}

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  var parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not a JSON object');
  return parsed;
}

function isOwnHook(h) {
  return Boolean(h) && OWN_COMMAND_RE.test(String(h.command || ''));
}

/** Claude Code nests commands in matcher groups; Cursor lists them directly. */
function withoutOwn(host, list) {
  if (host === 'cursor') return list.filter(function (h) { return !isOwnHook(h); });
  return list.map(function (g) {
    if (!g || !Array.isArray(g.hooks)) return g;
    return Object.assign({}, g, { hooks: g.hooks.filter(function (h) { return !isOwnHook(h); }) });
  }).filter(function (g) { return !g || !Array.isArray(g.hooks) || g.hooks.length > 0; });
}

function claudeEntries(command, flags) {
  var hook = function () { return [{ type: 'command', command: command }]; };
  return {
    UserPromptSubmit: { hooks: hook() },
    PreToolUse: { matcher: CLAUDE_RESTORE_MATCHER + (flags.restoreShell ? '|Bash' : ''), hooks: hook() },
    PostToolUse: { matcher: CLAUDE_MASK_MATCHER, hooks: hook() },
    SessionEnd: { hooks: hook() }
  };
}

/** The Claude Code plugin's .claude-plugin/hooks.json (not hooks/hooks.json, which Gemini CLI would also load): it runs the plugin's own copy of the CLI, so no npm fetch per call. */
function pluginHooks() {
  return asPluginHooks(claudeEntries('node "${CLAUDE_PLUGIN_ROOT}/bin/pasteshield-cli.js" hook claude', {}));
}

function cursorEntries(command) {
  return { beforeSubmitPrompt: { command: command }, beforeReadFile: { command: command } };
}

/** The Cursor plugin's .cursor-plugin/hooks.json: the events `hook install --cursor` writes, run from the plugin. */
function pluginCursorHooks() {
  return asPluginHooks(cursorEntries('node "${CURSOR_PLUGIN_ROOT}/bin/pasteshield-cli.js" hook cursor'));
}

function asPluginHooks(entries) {
  var hooks = {};
  Object.keys(entries).forEach(function (event) { hooks[event] = [entries[event]]; });
  return { hooks: hooks };
}

/** Merges our entries into the host's config, keeping every other hook; running it again changes nothing. */
function updateConfig(config, host, entries) {
  var hooks = Object.assign({}, config.hooks);
  Object.keys(hooks).forEach(function (event) {
    if (!Array.isArray(hooks[event])) return;
    var kept = withoutOwn(host, hooks[event]);
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  });
  Object.keys(entries || {}).forEach(function (event) {
    hooks[event] = [].concat(hooks[event] || [], [entries[event]]);
  });
  var out = Object.assign({}, config);
  if (host === 'cursor' && !out.version) out.version = 1;
  if (Object.keys(hooks).length) out.hooks = hooks;
  else delete out.hooks;
  return out;
}

function runInstall(flags) {
  if (HOSTS.indexOf(flags.host) === -1) {
    process.stderr.write('[PasteShield] Choose the agent: `pasteshield hook ' + flags.action + ' --claude` or `--cursor` [--project].\n');
    return 1;
  }
  var file = configPath(flags.host, flags.project);
  var config;
  try {
    config = readJson(file);
  } catch (e) {
    process.stderr.write('[PasteShield] Left ' + file + ' unchanged: it is not valid JSON (' + e.message + ').\n');
    return 1;
  }
  var entries = null;
  if (flags.action === 'install') {
    var command = hookCommand(flags.host, flags);
    entries = flags.host === 'claude' ? claudeEntries(command, flags) : cursorEntries(command);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(updateConfig(config, flags.host, entries), null, 2) + '\n', 'utf8');
  process.stdout.write('[PasteShield] ' + (entries ? 'Installed the agent hooks in ' : 'Removed the agent hooks from ') + file + '\n');
  return 0;
}

function runHook(opts) {
  var flags = hookFlags(opts.positionals);
  if (flags.action) return runInstall(flags);
  var event;
  try {
    event = JSON.parse(cli.readStdinSync());
  } catch (e) {
    process.stderr.write('[PasteShield] hook: expected one JSON hook event on stdin (' + e.message + ').\n');
    return 1;
  }
  var answer = handleHookEvent(event || {}, Object.assign({}, opts, { host: flags.host, restoreShell: flags.restoreShell }));
  if (answer) process.stdout.write(JSON.stringify(answer) + '\n');
  return 0;
}

module.exports = {
  vaultFileFor: vaultFileFor,
  lockAge: lockAge,
  withLock: withLock,
  reserveLiteralPlaceholders: reserveLiteralPlaceholders,
  mapStrings: mapStrings,
  isCursorEvent: isCursorEvent,
  handleHookEvent: handleHookEvent,
  hookFlags: hookFlags,
  hookCommand: hookCommand,
  updateConfig: updateConfig,
  pruneOldVaults: pruneOldVaults,
  runHook: runHook,
  pluginHooks: pluginHooks,
  pluginCursorHooks: pluginCursorHooks,
  CLAUDE_MASK_MATCHER: CLAUDE_MASK_MATCHER
};
