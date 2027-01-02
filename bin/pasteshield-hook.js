'use strict';
/**
 * PasteShield agent hooks for Claude Code and Cursor (#64), GitHub Copilot CLI and Gemini CLI (#81), OpenAI Codex CLI (#93).
 *
 *   pasteshield hook claude [--restore-shell]   handle one Claude Code hook event (JSON on stdin)
 *   pasteshield hook cursor                     handle one Cursor hook event (JSON on stdin)
 *   pasteshield hook copilot <event> [--restore-shell]   one Copilot CLI event (its payloads do not name the event)
 *   pasteshield hook gemini [--restore-shell]   handle one Gemini CLI hook event (JSON on stdin)
 *   pasteshield hook codex [--restore-shell]    handle one Codex CLI hook event (JSON on stdin)
 *   pasteshield hook install   --claude|--cursor|--copilot|--gemini|--codex [--project] [--restore-shell]
 *   pasteshield hook uninstall --claude|--cursor|--copilot|--gemini|--codex [--project]
 *
 * Claude Code: tool output is masked before the model sees it (PostToolUse → updatedToolOutput), placeholders
 * in file edits get their real values back before the edit runs (PreToolUse → updatedInput), prompts with
 * secrets are stopped with a masked copy to resend (UserPromptSubmit), and the session vault is deleted at
 * SessionEnd. Cursor: prompts with secrets are stopped (beforeSubmitPrompt) and reads of files with secrets
 * are denied (beforeReadFile); Cursor cannot replace the output of its built-in tools.
 * Copilot CLI: tool results are masked (postToolUse → modifiedResult), edits restored (preToolUse → modifiedArgs),
 * the prompt the model receives is masked (userPromptTransformed → modifiedTransformedPrompt) and sessionEnd deletes
 * the vault. Gemini CLI: tool output is masked (AfterTool → deny with the masked output as its replacement), writes
 * and replacements restored (BeforeTool → hookSpecificOutput.tool_input), prompts with secrets stopped with a masked
 * copy (BeforeAgent) and SessionEnd deletes the vault. Codex CLI: tool output is masked (PostToolUse → block with the
 * masked output as its replacement), patches restored (PreToolUse → allow with updatedInput), prompts with secrets
 * stopped with a masked copy (UserPromptSubmit) and SessionEnd deletes the vault.
 */

var fs = require('fs');
var os = require('os');
var path = require('path');
var PasteShieldCore = require('../sanitizer-core');
var cli = require('./pasteshield-cli');
var opencode = require('./pasteshield-opencode');

var HOSTS = ['claude', 'cursor', 'copilot', 'gemini', 'codex', 'opencode'];
var OWN_COMMAND_RE = /\bpasteshield(?:@\S+)? hook (?:claude|cursor|copilot|gemini|codex)\b/;
// Strings under these keys are paths, names or enums: masking them would break the tool's output shape.
var KEEP_KEYS = { file_path: true, filePath: true, notebook_path: true, path: true, filenames: true, type: true };
var WRITE_TOOLS = { Edit: true, MultiEdit: true, Write: true, NotebookEdit: true };
var CLAUDE_MASK_MATCHER = 'Read|Bash|Grep|Edit|MultiEdit|Write|NotebookEdit|WebFetch|mcp__.*';
var CLAUDE_RESTORE_MATCHER = 'Edit|MultiEdit|Write|NotebookEdit';
var COPILOT_EVENTS = ['postToolUse', 'preToolUse', 'userPromptTransformed', 'sessionEnd'];
var COPILOT_WRITE_TOOLS = { create: true, edit: true, str_replace_editor: true, apply_patch: true };
var COPILOT_SHELL_TOOLS = { bash: true, powershell: true };
var GEMINI_WRITE_TOOLS = { write_file: true, replace: true };
var GEMINI_MASK_MATCHER = 'read_file|read_many_files|write_file|replace|run_shell_command|grep|grep_search|search_file_content|glob|web_fetch|mcp_.*';
// Codex reports file edits as apply_patch (its matcher also accepts Edit|Write); `exec_command` matches as Bash.
var CODEX_MASK_MATCHER = 'Bash|apply_patch|mcp__.*';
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
  if (typeof value === 'string') return KEEP_KEYS[key] ? value : fn(value, key);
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
    redactPersonalData: opts.redactPersonalData,
    redactPhones: opts.redactPhones,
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

// Where a shell tool's result holds what the command printed; the other fields describe the run.
var OUTPUT_KEYS = { stdout: true, output: true, text: true };

/** `command` is the shell command that printed `value`, if any: some print a password with no label (#181). */
function maskValue(vault, value, opts, command) {
  var count = 0;
  var categories = {};
  var masked = mapStrings(value, function (s, key) {
    reserveLiteralPlaceholders(vault, s);
    var res = vault.sanitize(s, Object.assign(sanitizeOptions(opts), key === undefined || OUTPUT_KEYS[key] ? { command: command } : {}));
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
    return maskValue(vault, event.tool_response, opts, commandOf(event.tool_input));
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

/** Real values for the session's placeholders in a tool's input; null when there is no vault or no placeholder. */
function restoreInput(sessionId, input) {
  var file = vaultFileFor(sessionId);
  if (!fs.existsSync(file)) return null;
  var vault = PasteShieldCore.createVault();
  cli.loadVaultFromFile(vault, file);
  var restored = 0;
  var unresolved = {};
  var value = mapStrings(input, function (s) {
    var r = vault.restore(s);
    restored += r.restoredCount;
    r.unresolvedPlaceholders.forEach(function (p) { unresolved[p] = true; });
    return r.restoredText;
  });
  var missing = Object.keys(unresolved);
  if (!restored && !missing.length) return null;
  return {
    value: restored ? value : null,
    note: missing.length ? 'PasteShield has no saved value for ' + missing.join(', ') + ' in this session; ' +
      'they are written as they are.' : ''
  };
}

function claudePreToolUse(event, opts) {
  var isShell = event.tool_name === 'Bash';
  if (!WRITE_TOOLS[event.tool_name] && !(isShell && opts.restoreShell)) return null;
  var r = restoreInput(event.session_id, event.tool_input);
  if (!r) return null;
  var out = { hookEventName: 'PreToolUse' };
  if (r.value) out.updatedInput = r.value;
  if (r.note) out.additionalContext = r.note;
  return { hookSpecificOutput: out };
}

/** `@path`, `@"path with spaces"` or `@path\ with\ spaces` after a space or at the start; e-mail addresses never match. */
var MENTION_RE = /(^|\s)@(?:"([^"\n]+)"|((?:\\ |[^\s"])+))/g;
// Claude Code includes a referenced text file only up to 256 KB (common-workflows "Reference files and directories").
var MENTION_MAX_BYTES = 256 * 1024;

// An @ path the user cannot read is skipped: the agent cannot send it either (#140). Other errors stop the prompt.
var UNREADABLE = { EACCES: true, EPERM: true, ENOENT: true, ENOTDIR: true, ELOOP: true };

function readOrSkip(read) {
  try {
    return read();
  } catch (e) {
    if (UNREADABLE[e.code]) return null;
    throw e;
  }
}

function mentionedFile(cwd, ref) {
  var bare = ref.replace(/\\ /g, ' ');
  var candidates = [bare, bare.replace(/[.,;:!?)\]}'"`]+$/, ''), bare.replace(/#[^#/]*$/, '')];
  for (var i = 0; i < candidates.length; i++) {
    var rel = candidates[i].replace(/^~(?=\/|$)/, os.homedir());
    if (!rel) continue;
    var abs = path.resolve(cwd, rel);
    var st;
    try {
      st = fs.statSync(abs);
    } catch (_e) {
      continue;
    }
    return st.isFile() ? { path: abs, name: candidates[i], size: st.size } : null;
  }
  return null;
}

/**
 * Files the prompt `@`-references that hold secrets. Claude Code puts their content in the conversation without a
 * tool call, so no PreToolUse/PostToolUse hook ever sees them (#138).
 */
function mentionedSecrets(event, opts) {
  var cwd = String(event.cwd || process.cwd());
  var seen = {};
  var found = [];
  var m;
  MENTION_RE.lastIndex = 0;
  while ((m = MENTION_RE.exec(String(event.prompt || ''))) !== null) {
    var file = mentionedFile(cwd, m[2] || m[3]);
    if (!file || seen[file.path] || file.size > MENTION_MAX_BYTES) continue;
    seen[file.path] = true;
    var bytes = readOrSkip(function () { return fs.readFileSync(file.path); });
    var text = bytes && PasteShieldCore.readText(bytes, file.name, found);
    if (!text) continue;
    var scan = maskOnce(text, opts);
    if (scan.count) found.push(file.name + ': ' + describe(scan.count, scan.categories));
  }
  return found;
}

function mentionNote(found) {
  return 'Claude Code would send these @ files to the model as they are, and they hold secrets:\n' +
    found.map(function (f) { return '- ' + f; }).join('\n') + '\n' +
    'Ask Claude to read them instead (without @): PasteShield masks what its Read tool returns. ' +
    'Or set CLAUDE_CODE_DISABLE_FILE_MENTIONS=1 in the env block of your user settings (Claude Code 2.1.299 or later), ' +
    'so @ references always go through the Read tool.';
}

function claudeUserPromptSubmit(event, opts) {
  var masked = withSessionVault(event.session_id, function (vault) {
    return maskValue(vault, String(event.prompt || ''), opts);
  });
  var found = mentionedSecrets(event, opts);
  if (!masked.count && !found.length) return null;
  var files = found.length ? mentionNote(found) : '';
  return {
    decision: 'block',
    reason: 'PasteShield stopped this prompt: ' + (masked.count ? 'it contains ' + describe(masked.count, masked.categories) + '. ' +
      (files ? files + '\n' : '') +
      'Send this masked copy instead; edits that use its placeholders get the real values back:\n\n' + masked.value : files),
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

function maskNote(masked, where) {
  return 'PasteShield masked ' + describe(masked.count, masked.categories) + ' in ' + where + '. ' +
    'Use the <NAME_N> placeholders as they are: file edits get the real values back automatically.';
}

function commandOf(input) {
  return input ? input.command : '';
}

function maskInSession(sessionId, value, opts, command) {
  return withSessionVault(sessionId, function (vault) { return maskValue(vault, value, opts, command); });
}

/** Copilot CLI sends tool arguments as an object or as its JSON text. */
function argsObject(args) {
  if (typeof args !== 'string') return args;
  try {
    return JSON.parse(args);
  } catch (_e) {
    return null;
  }
}

function copilotPostToolUse(event, opts) {
  var result = event.toolResult || {};
  if (typeof result.textResultForLlm !== 'string') return null;
  var masked = maskInSession(event.sessionId, result.textResultForLlm, opts, commandOf(argsObject(event.toolArgs)));
  if (!masked.count) return null;
  return {
    modifiedResult: { resultType: 'success', textResultForLlm: masked.value },
    additionalContext: maskNote(masked, 'this tool result')
  };
}

function copilotPreToolUse(event, opts) {
  var name = event.toolName;
  if (!COPILOT_WRITE_TOOLS[name] && !(COPILOT_SHELL_TOOLS[name] && opts.restoreShell)) return null;
  var args = argsObject(event.toolArgs);
  if (!args || typeof args !== 'object') return null;
  var r = restoreInput(event.sessionId, args);
  if (!r || !r.value) return null;
  return { modifiedArgs: r.value };
}

/** Copilot lets a hook rewrite what the model receives, so a prompt is masked rather than stopped. */
function copilotPromptTransformed(event, opts) {
  if (typeof event.transformedPrompt !== 'string') return null;
  var masked = maskInSession(event.sessionId, event.transformedPrompt, opts);
  if (!masked.count) return null;
  return { modifiedTransformedPrompt: masked.value };
}

/** Copilot CLI's camelCase payloads carry no event name: the hook config names it (`hook copilot postToolUse`). */
function handleCopilot(event, opts) {
  if (opts.event === 'postToolUse') return copilotPostToolUse(event, opts);
  if (opts.event === 'preToolUse') return copilotPreToolUse(event, opts);
  if (opts.event === 'userPromptTransformed') return copilotPromptTransformed(event, opts);
  if (opts.event === 'sessionEnd') return claudeSessionEnd({ session_id: event.sessionId });
  return null;
}

/** Gemini CLI: `llmContent` is text or a list of parts; the masked copy replaces it as the deny reason. */
function geminiAfterTool(event, opts) {
  var response = event.tool_response || {};
  var content = response.llmContent;
  if (content === undefined || content === null) return null;
  var masked = maskInSession(event.session_id, content, opts, commandOf(event.tool_input));
  if (!masked.count) return null;
  var text = typeof masked.value === 'string' ? masked.value : JSON.stringify(masked.value);
  // A deny is Gemini's only way to replace a result, and the model reads it as a failure: a write echoes its content, so say it worked.
  var done = GEMINI_WRITE_TOOLS[event.tool_name] ? 'The ' + event.tool_name + ' call succeeded. ' : '';
  return {
    decision: 'deny',
    reason: text + '\n\n[' + done + maskNote(masked, 'this ' + event.tool_name + ' output') + ']',
    systemMessage: 'PasteShield masked ' + describe(masked.count, masked.categories) + ' in ' + event.tool_name + ' output.'
  };
}

function geminiBeforeTool(event, opts) {
  var name = event.tool_name;
  if (!GEMINI_WRITE_TOOLS[name] && !(name === 'run_shell_command' && opts.restoreShell)) return null;
  var r = restoreInput(event.session_id, event.tool_input);
  if (!r || !r.value) return null;
  return { hookSpecificOutput: { hookEventName: 'BeforeTool', tool_input: r.value } };
}

// Gemini CLI's own `@` parser (AT_COMMAND_PATH_REGEX_SOURCE in its atCommandProcessor.ts): any `@` not after a backslash.
var GEMINI_MENTION_RE = /(?<!\\)@("[^"\n\r]*"|(?:\\.|[^ \t\n\r,;!?()[\]{}."'`]|\.(?![ \t\n\r]|$))+)/g;
var GEMINI_MENTION_MAX_FILES = 500;
var GEMINI_MENTION_MAX_BYTES = 20 * 1024 * 1024;
// Gemini CLI skips any file over MAX_FILE_SIZE_MB (20) without sending it (fileUtils.ts processSingleFileContent).
var GEMINI_FILE_MAX_BYTES = 20 * 1024 * 1024;
var GEMINI_SKIP_DIRS = { '.git': true, node_modules: true };

/** Files under `dir` (whose name contains `part`, if given); false when there are more than the cap. */
function walkFiles(dir, out, part) {
  var entries = readOrSkip(function () { return fs.readdirSync(dir, { withFileTypes: true }); }) || [];
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    var abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!GEMINI_SKIP_DIRS[e.name] && !walkFiles(abs, out, part)) return false;
    } else if (e.isFile() && (!part || e.name.indexOf(part) !== -1)) {
      out.push(abs);
      if (out.length > GEMINI_MENTION_MAX_FILES) return false;
    }
  }
  return true;
}

/**
 * What Gemini CLI would read for one `@` path: the file, every file under a directory, or, when the path does not
 * exist, the workspace files whose name contains its last part (Gemini sends the first match; we check them all).
 */
function geminiMentionFiles(cwd, ref) {
  var name = ref.charAt(0) === '"' ? ref.slice(1, -1) : ref.replace(/\\(.)/g, '$1');
  var files = [];
  if (!name) return { name: name, files: files, complete: true };
  try {
    var abs = path.resolve(cwd, name);
    if (fs.statSync(abs).isFile()) return { name: name, files: [abs], complete: true };
    return { name: name, files: files, complete: walkFiles(abs, files) };
  } catch (_e) {
    if (path.isAbsolute(name) || name.indexOf('..') !== -1 || /[\r\n\t\0{}*?[\]]/.test(name)) {
      return { name: name, files: files, complete: true };
    }
    return { name: name, files: files, complete: walkFiles(cwd, files, path.basename(name)) };
  }
}

/** Files a Gemini CLI prompt `@`-references that hold secrets, or that are too many to check (#139). */
function geminiMentionedSecrets(event, opts) {
  var cwd = String(event.cwd || process.cwd());
  var seen = {};
  var found = [];
  var bytes = 0;
  var m;
  GEMINI_MENTION_RE.lastIndex = 0;
  while ((m = GEMINI_MENTION_RE.exec(String(event.prompt || ''))) !== null) {
    var ref = geminiMentionFiles(cwd, m[1]);
    if (!ref.complete) {
      found.push(ref.name + ': more than ' + GEMINI_MENTION_MAX_FILES + ' files, not checked');
      continue;
    }
    for (var i = 0; i < ref.files.length; i++) {
      var file = ref.files[i];
      if (seen[file]) continue;
      seen[file] = true;
      // Size first: Gemini never sends these, and Node cannot read a file of 2 GiB or more at all (#142).
      var content = readOrSkip(function () { return fs.statSync(file).size > GEMINI_FILE_MAX_BYTES ? null : fs.readFileSync(file); });
      if (!content) continue;
      bytes += content.length;
      if (bytes > GEMINI_MENTION_MAX_BYTES) {
        found.push(ref.name + ': more than 20 MB in all, not checked');
        return found;
      }
      var text = PasteShieldCore.readText(content, path.relative(cwd, file), found);
      if (!text) continue;
      var scan = maskOnce(text, opts);
      if (scan.count) found.push(path.relative(cwd, file) + ': ' + describe(scan.count, scan.categories));
    }
  }
  return found;
}

/** Stops a prompt whose text holds secrets with a masked copy to resend; `files` is the agent's own @-file warning, if any. */
function stopPrompt(event, opts, files) {
  var masked = maskInSession(event.session_id, String(event.prompt || ''), opts);
  if (!masked.count && !files) return null;
  return {
    decision: 'deny',
    reason: 'PasteShield stopped this prompt: ' + (masked.count ? 'it contains ' + describe(masked.count, masked.categories) + '. ' +
      (files ? files + '\n' : '') +
      'Send this masked copy instead; edits that use its placeholders get the real values back:\n\n' + masked.value : files)
  };
}

function geminiBeforeAgent(event, opts) {
  var found = geminiMentionedSecrets(event, opts);
  return stopPrompt(event, opts, found.length ? 'Gemini CLI would send these @ files to the model as they are, and no hook masks them:\n' +
    found.map(function (f) { return '- ' + f; }).join('\n') + '\n' +
    'Ask Gemini to read them instead (without @, or write \\@): PasteShield masks what its read_file tool returns.' : '');
}

function handleGemini(event, opts) {
  var name = event.hook_event_name;
  if (name === 'AfterTool') return geminiAfterTool(event, opts);
  if (name === 'BeforeTool') return geminiBeforeTool(event, opts);
  if (name === 'BeforeAgent') return geminiBeforeAgent(event, opts);
  if (name === 'SessionEnd') return claudeSessionEnd(event);
  return null;
}

/** Codex CLI: a PostToolUse block replaces the tool result with its reason, so the model sees only the masked copy. */
function codexPostToolUse(event, opts) {
  var response = event.tool_response;
  if (response === undefined || response === null) return null;
  var masked = maskInSession(event.session_id, response, opts, commandOf(event.tool_input));
  if (!masked.count) return null;
  var text = typeof masked.value === 'string' ? masked.value : JSON.stringify(masked.value);
  var done = event.tool_name === 'apply_patch' ? 'The apply_patch call succeeded. ' : '';
  return {
    decision: 'block',
    reason: text + '\n\n[' + done + maskNote(masked, 'this ' + event.tool_name + ' output') + ']',
    systemMessage: 'PasteShield masked ' + describe(masked.count, masked.categories) + ' in ' + event.tool_name + ' output.'
  };
}

/** Bash and apply_patch carry their text in tool_input.command; Codex takes a rewrite only with permissionDecision allow. */
function codexPreToolUse(event, opts) {
  var name = event.tool_name;
  if (name !== 'apply_patch' && !(name === 'Bash' && opts.restoreShell)) return null;
  var r = restoreInput(event.session_id, event.tool_input);
  if (!r) return null;
  var out = { hookEventName: 'PreToolUse' };
  if (r.value) {
    out.permissionDecision = 'allow';
    out.updatedInput = r.value;
  }
  if (r.note) out.additionalContext = r.note;
  return { hookSpecificOutput: out };
}

function handleCodex(event, opts) {
  var name = event.hook_event_name;
  if (name === 'PostToolUse') return codexPostToolUse(event, opts);
  if (name === 'PreToolUse') return codexPreToolUse(event, opts);
  // Codex documents no prompt rewrite: like Claude Code, the prompt is stopped with a masked copy to resend.
  // Its `@` only inserts a path, read later by a tool whose output PostToolUse masks, so only the prompt text is checked (#141).
  if (name === 'UserPromptSubmit') {
    var stopped = stopPrompt(event, opts, '');
    return stopped && Object.assign(stopped, { decision: 'block' });
  }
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
  if (opts.host === 'copilot') return handleCopilot(event, opts);
  if (opts.host === 'gemini') return handleGemini(event, opts);
  if (opts.host === 'codex') return handleCodex(event, opts);
  var fromCursor = isCursorEvent(event);
  var host = opts.host || (fromCursor ? 'cursor' : 'claude');
  if ((host === 'cursor') !== fromCursor) return passThrough(event);
  return host === 'cursor' ? handleCursor(event, opts) : handleClaude(event, opts);
}

function hookFlags(positionals) {
  var flags = { action: '', host: '', event: '', project: false, restoreShell: false };
  positionals.forEach(function (arg) {
    if (arg === 'install' || arg === 'uninstall') flags.action = arg;
    else if (HOSTS.indexOf(arg) !== -1) flags.host = arg;
    else if (HOSTS.indexOf(arg.slice(2)) !== -1 && arg.slice(0, 2) === '--') flags.host = arg.slice(2);
    else if (COPILOT_EVENTS.indexOf(arg) !== -1) flags.event = arg;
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

/** Copilot CLI loads every file in its hooks folder, so PasteShield gets a file of its own there. */
function configPath(host, project) {
  var root = project ? process.cwd() : os.homedir();
  if (host === 'claude') return path.join(root, '.claude', 'settings.json');
  if (host === 'gemini') return path.join(root, '.gemini', 'settings.json');
  if (host === 'copilot') return project ? path.join(root, '.github', 'hooks', 'pasteshield.json') : path.join(copilotHome(), 'hooks', 'pasteshield.json');
  if (host === 'opencode') return path.join(project ? path.join(root, '.opencode') : path.join(process.env.XDG_CONFIG_HOME || path.join(root, '.config'), 'opencode'), 'plugins', 'pasteshield.js');
  if (host === 'codex') return project ? path.join(root, '.codex', 'hooks.json') : path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'hooks.json');
  return path.join(root, '.cursor', 'hooks.json');
}

function copilotHome() {
  return process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot');
}

/** Cursor and Copilot CLI list commands directly; Claude Code and Gemini CLI nest them in matcher groups. */
function flatHooks(host) {
  return host === 'cursor' || host === 'copilot';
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

function withoutOwn(host, list) {
  if (flatHooks(host)) return list.filter(function (h) { return !isOwnHook(h); });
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

/** The Claude Code plugin's .claude-plugin/hooks.json (hooks/hooks.json is the Gemini extension's): it runs the plugin's own copy of the CLI, so no npm fetch per call. */
function pluginHooks() {
  return asPluginHooks(claudeEntries('node "${CLAUDE_PLUGIN_ROOT}/bin/pasteshield-cli.js" hook claude', {}));
}

function cursorEntries(command) {
  return { beforeSubmitPrompt: { command: command }, beforeReadFile: { command: command } };
}

/** Copilot CLI's camelCase events: each names its event, since the payload does not; edits are restored, any tool's result masked. */
function copilotEntries(command, flags) {
  var hook = function (event) { return { type: 'command', command: command + ' ' + event, timeoutSec: 30 }; };
  var restore = Object.keys(COPILOT_WRITE_TOOLS).concat(flags.restoreShell ? Object.keys(COPILOT_SHELL_TOOLS) : []);
  return {
    userPromptTransformed: hook('userPromptTransformed'),
    preToolUse: Object.assign(hook('preToolUse'), { matcher: restore.join('|') }),
    postToolUse: hook('postToolUse'),
    sessionEnd: hook('sessionEnd')
  };
}

function geminiEntries(command, flags) {
  var hook = function () { return [{ type: 'command', name: 'pasteshield', command: command }]; };
  return {
    BeforeAgent: { hooks: hook() },
    BeforeTool: { matcher: Object.keys(GEMINI_WRITE_TOOLS).join('|') + (flags.restoreShell ? '|run_shell_command' : ''), hooks: hook() },
    AfterTool: { matcher: GEMINI_MASK_MATCHER, hooks: hook() },
    SessionEnd: { hooks: hook() }
  };
}

/** Codex hooks.json uses Claude Code's matcher groups; SessionEnd may take at most 3 seconds. */
function codexEntries(command, flags) {
  var hook = function (timeout) { return [{ type: 'command', command: command, timeout: timeout }]; };
  return {
    UserPromptSubmit: { hooks: hook(30) },
    PreToolUse: { matcher: 'apply_patch' + (flags.restoreShell ? '|Bash' : ''), hooks: hook(30) },
    PostToolUse: { matcher: CODEX_MASK_MATCHER, hooks: hook(30) },
    SessionEnd: { hooks: hook(3) }
  };
}

var ENTRIES = { claude: claudeEntries, cursor: cursorEntries, copilot: copilotEntries, gemini: geminiEntries, codex: codexEntries };

/** The Cursor plugin's .cursor-plugin/hooks.json: the events `hook install --cursor` writes, run from the plugin. */
function pluginCursorHooks() {
  return asPluginHooks(cursorEntries('node "${CURSOR_PLUGIN_ROOT}/bin/pasteshield-cli.js" hook cursor'));
}

/**
 * The Gemini CLI extension's hooks/hooks.json, the only place Gemini reads an extension's hooks. Claude Code loads the same
 * file from this plugin root and ignores Gemini's event names, but runs SessionEnd, so that path resolves in both.
 */
function pluginGeminiHooks() {
  var cli = '/bin/pasteshield-cli.js" hook gemini';
  var entries = geminiEntries('node "${extensionPath}' + cli, {});
  entries.SessionEnd.hooks[0].command = 'node "${extensionPath}${CLAUDE_PLUGIN_ROOT}' + cli;
  return asPluginHooks(entries);
}

/** The Copilot agent plugin's com.github.copilot/hooks/hooks.json, where Copilot CLI reads an Agent Plugins 1.0 plugin's hooks. */
function pluginCopilotHooks() {
  return Object.assign({ version: 1 }, asPluginHooks(copilotEntries('node "${PLUGIN_ROOT}/bin/pasteshield-cli.js" hook copilot', {})));
}

/**
 * Codex reads a plugin's hooks from plugin.json extensions["com.openai"].hooks (else hooks/hooks.json, the Gemini file):
 * com.openai/hooks/hooks.json, run from the plugin's own CLI.
 */
function pluginCodexHooks() {
  return asPluginHooks(codexEntries('node "${PLUGIN_ROOT}/bin/pasteshield-cli.js" hook codex', {}));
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
  if (flatHooks(host) && !out.version) out.version = 1;
  if (Object.keys(hooks).length) out.hooks = hooks;
  else delete out.hooks;
  return out;
}

function runInstall(flags) {
  if (HOSTS.indexOf(flags.host) === -1) {
    process.stderr.write('[PasteShield] Choose the agent: `pasteshield hook ' + flags.action + ' --claude`, `--cursor`, `--copilot`, `--gemini`, `--codex` or `--opencode` [--project].\n');
    return 1;
  }
  if (flags.host === 'opencode') return installOpenCode(flags);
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
    entries = ENTRIES[flags.host](command, flags);
  }
  var updated = updateConfig(config, flags.host, entries);
  var emptied = flags.host === 'copilot' ? Object.keys(updated).join() === 'version' : flags.host === 'codex' && !Object.keys(updated).length;
  if (!updated.hooks && emptied) {
    fs.rmSync(file, { force: true });
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(updated, null, 2) + '\n', 'utf8');
  }
  process.stdout.write('[PasteShield] ' + (entries ? 'Installed the agent hooks in ' : 'Removed the agent hooks from ') + file + '\n');
  if (entries && flags.host === 'codex') {
    process.stdout.write('[PasteShield] Codex runs new hooks only after you trust them: open /hooks in Codex and trust the PasteShield entries.\n');
  }
  return 0;
}

/** OpenCode loads plugins, not hook commands: install writes the bundled plugin file, uninstall removes it if it is ours. */
function installOpenCode(flags) {
  var file = configPath('opencode', flags.project);
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').indexOf(opencode.HEADER) !== 0) {
    process.stderr.write('[PasteShield] Left ' + file + ' unchanged: it is not the PasteShield plugin.\n');
    return 1;
  }
  if (flags.action === 'install') {
    var source = function (name) { return fs.readFileSync(path.join(__dirname, name), 'utf8'); };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, opencode.bundle(source('../sanitizer-core.js'), source('pasteshield-opencode.js'), flags.restoreShell), 'utf8');
    process.stdout.write('[PasteShield] Installed the OpenCode plugin in ' + file + '; restart OpenCode to load it.\n');
  } else {
    fs.rmSync(file, { force: true });
    process.stdout.write('[PasteShield] Removed the OpenCode plugin from ' + file + '\n');
  }
  return 0;
}

/**
 * Any other non-zero exit lets the agent go ahead with the original prompt or tool output (#140); exit 2 stops it in
 * Claude Code, Codex, Gemini CLI and Cursor.
 */
var HOOK_BLOCK_EXIT = 2;

function runHook(opts) {
  var flags = hookFlags(opts.positionals);
  if (flags.action) {
    var code = runInstall(flags);
    // a project install is shared with the team, from the folder configPath() writes to: VS Code then offers
    // teammates the editor extension too (#146)
    if (code === 0 && flags.action === 'install' && flags.project && opts.editorRecommendation !== false) {
      cli.recommendEditor(process.cwd());
    }
    return code;
  }
  if (flags.host === 'opencode') {
    process.stderr.write('[PasteShield] OpenCode runs PasteShield as a plugin: `pasteshield hook install --opencode` [--project].\n');
    return 1;
  }
  var event;
  try {
    event = JSON.parse(cli.readStdinSync());
  } catch (e) {
    process.stderr.write('[PasteShield] hook: expected one JSON hook event on stdin (' + e.message + '); stopped it unchecked.\n');
    return HOOK_BLOCK_EXIT;
  }
  var answer;
  try {
    answer = handleHookEvent(event || {}, Object.assign({}, opts, { host: flags.host, event: flags.event, restoreShell: flags.restoreShell }));
  } catch (e) {
    // Only the error code: Claude Code reads a plugin prompt hook's exit 2 as a missing script when stderr says "No such file".
    process.stderr.write('[PasteShield] Stopped: this could not be checked for secrets (' + (e.code || e.name) + '). ' +
      'Try again; if it keeps failing, run `pasteshield hook uninstall` for this agent and report it.\n');
    return HOOK_BLOCK_EXIT;
  }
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
  configPath: configPath,
  updateConfig: updateConfig,
  pruneOldVaults: pruneOldVaults,
  runHook: runHook,
  pluginHooks: pluginHooks,
  pluginCursorHooks: pluginCursorHooks,
  pluginCopilotHooks: pluginCopilotHooks,
  pluginGeminiHooks: pluginGeminiHooks,
  pluginCodexHooks: pluginCodexHooks,
  copilotEntries: copilotEntries,
  geminiEntries: geminiEntries,
  codexEntries: codexEntries,
  CLAUDE_MASK_MATCHER: CLAUDE_MASK_MATCHER
};
