'use strict';

// Agent hooks for Claude Code and Cursor (#64): recorded hook events in, host-format answers out.

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');

var h = require('./helpers/harness');
var Core = require('../sanitizer-core');
var hook = require('../bin/pasteshield-hook');

var SCRATCH = h.scratchDir('hook');
var OPENAI = 'sk-proj-EXAMPLE000000000000000000000001';
var GITHUB = 'ghp_EXAMPLE00000000000000000000000001';
var ENV_FILE = 'OPENAI_API_KEY=' + OPENAI + '\nNOTE=<OPENAI_KEY_1> is a literal\n';
var PINNED = 'npx --yes pasteshield@' + Core.VERSION;

function tmp(label) {
  return fs.mkdtempSync(path.join(SCRATCH, label + '-'));
}

/** Runs fn with a fresh agent vault directory; fn gets the directory. */
function withAgentDir(fn) {
  var dir = tmp('agent');
  return h.withEnv({ PASTESHIELD_AGENT_DIR: dir }, function () { return fn(dir); });
}

function claude(name, fields) {
  return Object.assign({ session_id: 'sess-1', cwd: '/repo', hook_event_name: name }, fields);
}

function cursor(name, fields) {
  return Object.assign({ conversation_id: 'conv-1', cursor_version: '1.7.2', hook_event_name: name }, fields);
}

function readEnvOutput(opts) {
  return hook.handleHookEvent(claude('PostToolUse', {
    tool_name: 'Read',
    tool_input: { file_path: '/repo/.env' },
    tool_response: { type: 'text', file: { filePath: '/repo/.env', content: ENV_FILE, numLines: 2 } }
  }), opts || {});
}

test.describe('Claude Code events', function () {
  test('a Read of .env reaches the model with placeholders only; a literal placeholder keeps its number', function () {
    return withAgentDir(function (dir) {
      var out = readEnvOutput().hookSpecificOutput;
      assert.equal(out.hookEventName, 'PostToolUse');
      assert.deepEqual(out.updatedToolOutput, {
        type: 'text',
        file: { filePath: '/repo/.env', content: 'OPENAI_API_KEY=<OPENAI_KEY_2>\nNOTE=<OPENAI_KEY_1> is a literal\n', numLines: 2 }
      });
      assert.match(out.additionalContext, /masked 1 secret \(OPENAI_KEY\)/);
      var vaultFile = path.join(dir, 'sess-1.json');
      assert.equal(fs.statSync(vaultFile).mode & 0o777, 0o600);
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      // The same secret keeps its placeholder for the whole session; nothing new means the vault is not rewritten.
      var before = fs.readFileSync(vaultFile, 'utf8');
      assert.equal(readEnvOutput().hookSpecificOutput.updatedToolOutput.file.content.indexOf('<OPENAI_KEY_2>'), 15);
      assert.equal(fs.readFileSync(vaultFile, 'utf8'), before);
    });
  });

  test('clean tool output, Bash output with two secrets and MCP content blocks', function () {
    return withAgentDir(function () {
      assert.equal(hook.handleHookEvent(claude('PostToolUse', { tool_name: 'Bash', tool_response: { stdout: 'ok', stderr: '', interrupted: false } }), {}), null);
      var bash = hook.handleHookEvent(claude('PostToolUse', {
        tool_name: 'Bash',
        tool_response: { stdout: 'token ' + GITHUB + ' key ' + OPENAI, stderr: '', interrupted: false, isImage: false }
      }), {}).hookSpecificOutput;
      assert.deepEqual(bash.updatedToolOutput, { stdout: 'token <GITHUB_TOKEN_1> key <OPENAI_KEY_1>', stderr: '', interrupted: false, isImage: false });
      assert.match(bash.additionalContext, /2 secrets \(OPENAI_KEY, GITHUB_TOKEN\)/);
      var mcp = hook.handleHookEvent(claude('PostToolUse', {
        tool_name: 'mcp__db__query',
        tool_response: [{ type: 'text', text: 'conn ' + GITHUB }]
      }), {}).hookSpecificOutput;
      assert.deepEqual(mcp.updatedToolOutput, [{ type: 'text', text: 'conn <GITHUB_TOKEN_1>' }]);
    });
  });

  test('grep output and a pasted grep line hide the password (#191)', function () {
    return withAgentDir(function () {
      var P = 'Tr0ub4dor-Horse88';
      var bash = hook.handleHookEvent(claude('PostToolUse', {
        tool_name: 'Bash', tool_input: { command: 'grep -n DB_ .env' }, tool_response: { stdout: '3:DB_PASSWORD=' + P + '\n4:DB_HOST=db', stderr: '', interrupted: false }
      }), {}).hookSpecificOutput;
      assert.equal(bash.updatedToolOutput.stdout, '3:DB_PASSWORD=<ENV_SECRET_1>\n4:DB_HOST=db');
      var grep = hook.handleHookEvent(claude('PostToolUse', {
        tool_name: 'Grep', tool_input: { pattern: 'DB_' }, tool_response: { mode: 'content', numFiles: 0, content: 'config/.env:3:DB_PASSWORD=' + P, numLines: 1 }
      }), {}).hookSpecificOutput;
      assert.equal(grep.updatedToolOutput.content, 'config/.env:3:DB_PASSWORD=<ENV_SECRET_1>');
      var prompt = hook.handleHookEvent(claude('UserPromptSubmit', { prompt: 'why does this fail?\n.env:3:DB_PASSWORD=' + P }), {});
      assert.equal(prompt.decision, 'block');
      assert.equal(prompt.reason.indexOf(P), -1);
    });
  });

  test('edits and writes get the real values back; unknown placeholders are named, not invented', function () {
    return withAgentDir(function () {
      readEnvOutput();
      var edit = hook.handleHookEvent(claude('PreToolUse', {
        tool_name: 'MultiEdit',
        tool_input: { file_path: '/repo/<OPENAI_KEY_2>.env', edits: [{ old_string: 'OPENAI_API_KEY=<OPENAI_KEY_2>', new_string: 'KEY=<OPENAI_KEY_2>', replace_all: false }] }
      }), {}).hookSpecificOutput;
      assert.equal(edit.hookEventName, 'PreToolUse');
      assert.equal(edit.permissionDecision, undefined, 'the user\'s permission prompt still decides');
      assert.deepEqual(edit.updatedInput, {
        file_path: '/repo/<OPENAI_KEY_2>.env',
        edits: [{ old_string: 'OPENAI_API_KEY=' + OPENAI, new_string: 'KEY=' + OPENAI, replace_all: false }]
      });
      assert.equal(edit.additionalContext, undefined);

      var mixed = hook.handleHookEvent(claude('PreToolUse', { tool_name: 'Write', tool_input: { content: '<OPENAI_KEY_2> <OPENAI_KEY_1>' } }), {}).hookSpecificOutput;
      assert.equal(mixed.updatedInput.content, OPENAI + ' <OPENAI_KEY_1>');
      assert.match(mixed.additionalContext, /no saved value for <OPENAI_KEY_1>/);

      var escaped = hook.handleHookEvent(claude('PreToolUse', { tool_name: 'Write', tool_input: { content: '&lt;OPENAI_KEY_2&gt; %3COPENAI_KEY_2%3E &lt;DB_URI_9&gt;' } }), {}).hookSpecificOutput;
      assert.equal(escaped.updatedInput.content, OPENAI + ' ' + OPENAI + ' &lt;DB_URI_9&gt;', '#212');
      assert.match(escaped.additionalContext, /no saved value for <DB_URI_9>/);

      var onlyUnknown = hook.handleHookEvent(claude('PreToolUse', { tool_name: 'Edit', tool_input: { old_string: 'a', new_string: '<DB_URI_9>' } }), {}).hookSpecificOutput;
      assert.equal(onlyUnknown.updatedInput, undefined);
      assert.match(onlyUnknown.additionalContext, /<DB_URI_9>/);

      assert.equal(hook.handleHookEvent(claude('PreToolUse', { tool_name: 'Edit', tool_input: { old_string: 'a', new_string: 'b' } }), {}), null);
      assert.equal(hook.handleHookEvent(claude('PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/x' } }), {}), null);
    });
  });

  test('shell commands are restored only with --restore-shell; no vault means nothing to restore', function () {
    return withAgentDir(function () {
      var call = claude('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'curl -H "Authorization: <OPENAI_KEY_2>" https://example.com' } });
      assert.equal(hook.handleHookEvent(call, { restoreShell: true }), null, 'no vault for this session yet');
      readEnvOutput();
      assert.equal(hook.handleHookEvent(call, {}), null);
      assert.equal(hook.handleHookEvent(call, { restoreShell: true }).hookSpecificOutput.updatedInput.command,
        'curl -H "Authorization: ' + OPENAI + '" https://example.com');
    });
  });

  test('a prompt with a secret is stopped with a masked copy whose placeholders later restore', function () {
    return withAgentDir(function () {
      assert.equal(hook.handleHookEvent(claude('UserPromptSubmit', { prompt: 'refactor the parser' }), {}), null);
      assert.equal(hook.handleHookEvent(claude('UserPromptSubmit', {}), {}), null);
      var blocked = hook.handleHookEvent(claude('UserPromptSubmit', { prompt: 'deploy with ' + GITHUB }), {});
      assert.equal(blocked.decision, 'block');
      assert.match(blocked.reason, /1 secret \(GITHUB_TOKEN\)/);
      assert.ok(blocked.reason.endsWith('\n\ndeploy with <GITHUB_TOKEN_1>'));
      assert.equal(blocked.reason.indexOf(GITHUB), -1);
      assert.deepEqual(blocked.hookSpecificOutput, { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true });
      var write = hook.handleHookEvent(claude('PreToolUse', { tool_name: 'Write', tool_input: { content: 'T=<GITHUB_TOKEN_1>' } }), {});
      assert.equal(write.hookSpecificOutput.updatedInput.content, 'T=' + GITHUB);
    });
  });

  test('a prompt that @-references a file with secrets is stopped, naming the file and kinds, never the values (#138)', function () {
    return withAgentDir(function () {
      var cwd = tmp('mention');
      var home = tmp('mention-home');
      h.writeTree(cwd, {
        '.env': ENV_FILE,
        'clean.txt': 'nothing secret here',
        'example.com': 'token ' + GITHUB,
        'my notes.md': 'token ' + GITHUB,
        'src/app.js': 'const k = "' + GITHUB + '";\n',
        'big.log': 'x'.repeat(256 * 1024 + 1) + OPENAI,
        'blob.bin': h.BINARY_HEAD + OPENAI,
        'utf16.txt': Buffer.from('\ufeffkey ' + OPENAI + '\n', 'utf16le'),
        'odd.env': h.BINARY_HEAD
      });
      h.writeTree(home, { 'cfg.env': 'OPENAI_API_KEY=' + OPENAI });
      return h.withEnv({ HOME: home, USERPROFILE: home }, function () {
        function ask(prompt, fields) {
          return hook.handleHookEvent(claude('UserPromptSubmit', Object.assign({ cwd: cwd, prompt: prompt }, fields)), {});
        }
        var out = ask('Fix the failing deploy, config is in @.env');
        assert.equal(out.decision, 'block');
        assert.deepEqual(out.hookSpecificOutput, { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true });
        assert.match(out.reason, /^PasteShield stopped this prompt: Claude Code would send these @ files/);
        assert.match(out.reason, /\n- \.env: 1 secret \(OPENAI_KEY\)\n/);
        assert.match(ask('see @utf16.txt and @odd.env').reason, /\n- utf16\.txt: 1 secret \(OPENAI_KEY\)\n- odd\.env: not readable as text\n/, '#220');
        assert.match(out.reason, /CLAUDE_CODE_DISABLE_FILE_MENTIONS=1/);
        assert.equal(out.reason.indexOf(OPENAI), -1);

        [
          'explain @clean.txt', 'about @nofile', 'what is in @src', 'summarize @big.log', 'see @blob.bin',
          'look at @)', 'hi @'
        ].forEach(function (p) { assert.equal(ask(p), null, p); });
        assert.equal(hook.handleHookEvent(claude('UserPromptSubmit', { cwd: cwd, prompt: 'mail me@example.com' }), { redactEmails: false }), null);

        var several = ask('compare @"my notes.md", @my\\ notes.md and @src/app.js#L1-2 with @' + path.join(cwd, '.env') + '. Also @.env');
        assert.deepEqual(several.reason.split('\n').filter(function (l) { return l.indexOf('- ') === 0; }), [
          '- my notes.md: 1 secret (GITHUB_TOKEN)', '- src/app.js: 1 secret (GITHUB_TOKEN)', '- ' + path.join(cwd, '.env') + ': 1 secret (OPENAI_KEY)'
        ]);
        assert.match(ask('read @~/cfg.env').reason, /- ~\/cfg\.env: 1 secret/);

        var both = ask('deploy with ' + GITHUB + ' and @.env');
        assert.match(both.reason, /^PasteShield stopped this prompt: it contains 1 secret \(GITHUB_TOKEN\)\. Claude Code would send/);
        assert.ok(both.reason.endsWith('\n\ndeploy with <GITHUB_TOKEN_1> and @.env'));
        assert.equal(both.reason.indexOf(OPENAI) + both.reason.indexOf(GITHUB), -2);

        var prev = process.cwd();
        process.chdir(cwd);
        try {
          assert.match(hook.handleHookEvent({ session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: '@.env' }, {}).reason, /- \.env: 1 secret/);
        } finally {
          process.chdir(prev);
        }
      });
    });
  });

  test('SessionEnd deletes the session vault and vaults older than 7 days; other events are ignored', function () {
    return withAgentDir(function (dir) {
      readEnvOutput();
      fs.writeFileSync(path.join(dir, 'old.json'), '{}');
      fs.writeFileSync(path.join(dir, 'recent.json'), '{}');
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
      var old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
      fs.utimesSync(path.join(dir, 'old.json'), old, old);
      fs.utimesSync(path.join(dir, 'notes.txt'), old, old);
      assert.equal(hook.handleHookEvent(claude('SessionEnd', { reason: 'other' }), {}), null);
      assert.deepEqual(fs.readdirSync(dir).sort(), ['notes.txt', 'recent.json']);
      assert.equal(hook.handleHookEvent(claude('Stop', {}), {}), null);
    });
  });

  test('pruning with no vault directory is a no-op', function () {
    return h.withEnv({ PASTESHIELD_AGENT_DIR: path.join(SCRATCH, 'missing') }, function () {
      hook.pruneOldVaults(Date.now());
      assert.equal(fs.existsSync(path.join(SCRATCH, 'missing')), false);
    });
  });

  test('a 1 MB tool output is masked in linear time', function () {
    return withAgentDir(function () {
      var line = 'INFO request served in 12 ms by worker-7 for tenant acme with status 200 and no secrets at all\n';
      var big = line.repeat(Math.ceil(1048576 / line.length)) + 'GITHUB_TOKEN=' + GITHUB + '\n';
      var started = process.cpuUsage();
      var out = hook.handleHookEvent(claude('PostToolUse', { tool_name: 'Bash', tool_response: { stdout: big, stderr: '' } }), {});
      var ms = process.cpuUsage(started).user / 1000; // not the clock: other work on the machine slows that
      assert.ok(ms < 5000, 'took ' + ms + ' ms');
      assert.ok(out.hookSpecificOutput.updatedToolOutput.stdout.endsWith('GITHUB_TOKEN=<GITHUB_TOKEN_1>\n'));
    });
  });
});

test.describe('Cursor events', function () {
  test('beforeSubmitPrompt stops a prompt with a secret and shows the masked copy', function () {
    assert.deepEqual(hook.handleHookEvent(cursor('beforeSubmitPrompt', { prompt: 'hello' }), { host: 'cursor' }), { continue: true });
    var stop = hook.handleHookEvent(cursor('beforeSubmitPrompt', { prompt: 'use ' + GITHUB }), { host: 'cursor' });
    assert.equal(stop.continue, false);
    assert.ok(stop.user_message.endsWith('\n\nuse <GITHUB_TOKEN_1>'));
    assert.equal(stop.user_message.indexOf(GITHUB), -1);
  });

  test('beforeReadFile denies a file with secrets, naming the file and categories but never the values', function () {
    var deny = hook.handleHookEvent(cursor('beforeReadFile', { file_path: '/repo/config/.env', content: ENV_FILE }), {});
    assert.equal(deny.permission, 'deny');
    assert.match(deny.user_message, /kept \.env from the agent: it contains 1 secret \(OPENAI_KEY\)/);
    assert.equal(deny.user_message.indexOf(OPENAI), -1);
    assert.match(hook.handleHookEvent(cursor('beforeReadFile', { content: ENV_FILE }), {}).user_message, /kept this file/);
    assert.deepEqual(hook.handleHookEvent(cursor('beforeReadFile', { file_path: '/repo/a.js' }), {}), { permission: 'allow' });
    assert.deepEqual(hook.handleHookEvent(cursor('stop', {}), { host: 'cursor' }), {});
  });

  test('Claude entries that Cursor imports pass through in Cursor\'s shape (no double blocking)', function () {
    var asClaude = { host: 'claude' };
    assert.deepEqual(hook.handleHookEvent(cursor('beforeSubmitPrompt', { prompt: 'use ' + GITHUB }), asClaude), { continue: true });
    ['preToolUse', 'beforeReadFile', 'beforeTabFileRead', 'beforeShellExecution', 'beforeMCPExecution', 'subagentStart'].forEach(function (name) {
      assert.deepEqual(hook.handleHookEvent(cursor(name, { content: ENV_FILE }), asClaude), { permission: 'allow' }, name);
    });
    assert.deepEqual(hook.handleHookEvent({ hook_event_name: 'postToolUse', tool_output: OPENAI }, asClaude), {});
    assert.deepEqual(hook.handleHookEvent({ cursor_version: '1.7.2' }, asClaude), {});
    // A Cursor entry never answers a Claude Code event.
    assert.equal(hook.handleHookEvent(claude('UserPromptSubmit', { prompt: GITHUB }), { host: 'cursor' }), null);
    assert.equal(hook.isCursorEvent({}), false);
  });
});

test.describe('GitHub Copilot CLI events (#81)', function () {
  function copilot(event, fields, opts) {
    return hook.handleHookEvent(Object.assign({ sessionId: 'cop-1', timestamp: 1, cwd: '/repo' }, fields),
      Object.assign({ host: 'copilot', event: event }, opts));
  }

  test('a tool result reaches the model masked; edits get the real values back, shell only with --restore-shell', function () {
    return withAgentDir(function (dir) {
      var out = copilot('postToolUse', { toolName: 'view', toolArgs: { path: '/repo/.env' },
        toolResult: { resultType: 'success', textResultForLlm: ENV_FILE } });
      assert.deepEqual(out.modifiedResult, { resultType: 'success',
        textResultForLlm: 'OPENAI_API_KEY=<OPENAI_KEY_2>\nNOTE=<OPENAI_KEY_1> is a literal\n' });
      assert.match(out.additionalContext, /masked 1 secret \(OPENAI_KEY\) in this tool result/);
      assert.ok(fs.existsSync(path.join(dir, 'cop-1.json')));
      assert.equal(copilot('postToolUse', { toolName: 'view', toolResult: { textResultForLlm: 'clean' } }), null);
      assert.equal(copilot('postToolUse', { toolName: 'view' }), null);

      var edit = copilot('preToolUse', { toolName: 'edit', toolArgs: JSON.stringify({ path: 'a', new_str: 'k=<OPENAI_KEY_2>' }) });
      assert.deepEqual(edit, { modifiedArgs: { path: 'a', new_str: 'k=' + OPENAI } });
      var create = copilot('preToolUse', { toolName: 'create', toolArgs: { path: 'b', file_text: '<OPENAI_KEY_2>' } });
      assert.equal(create.modifiedArgs.file_text, OPENAI);
      assert.equal(copilot('preToolUse', { toolName: 'edit', toolArgs: { path: 'a', new_str: '<OPENAI_KEY_9>' } }), null, 'unknown placeholders are written as they are');
      assert.equal(copilot('preToolUse', { toolName: 'apply_patch', toolArgs: '*** Begin Patch <OPENAI_KEY_2>' }), null, 'non-JSON args are left alone');
      var shell = { toolName: 'bash', toolArgs: { command: 'echo <OPENAI_KEY_2>' } };
      assert.equal(copilot('preToolUse', shell), null);
      assert.equal(copilot('preToolUse', shell, { restoreShell: true }).modifiedArgs.command, 'echo ' + OPENAI);
      assert.equal(copilot('preToolUse', { toolName: 'edit', sessionId: 'none', toolArgs: { new_str: '<OPENAI_KEY_2>' } }), null);
    });
  });

  test('the prompt the model receives is masked; sessionEnd deletes the vault; other events say nothing', function () {
    return withAgentDir(function (dir) {
      var out = copilot('userPromptTransformed', { prompt: 'use ' + GITHUB, transformedPrompt: 'ctx\nuse ' + GITHUB });
      assert.equal(out.modifiedTransformedPrompt.indexOf(GITHUB), -1);
      assert.match(out.modifiedTransformedPrompt, /^ctx\nuse <GITHUB_[A-Z_]+_1>$/);
      assert.equal(copilot('userPromptTransformed', { transformedPrompt: 'hello' }), null);
      assert.equal(copilot('userPromptTransformed', {}), null);
      assert.ok(fs.existsSync(path.join(dir, 'cop-1.json')));
      assert.equal(copilot('sessionEnd', { reason: 'complete' }), null);
      assert.ok(!fs.existsSync(path.join(dir, 'cop-1.json')));
      assert.equal(copilot('', {}), null);
    });
  });

  test('copilotEntries name each event in the command and restore only edit tools unless shells are asked for', function () {
    var e = hook.copilotEntries('pasteshield hook copilot', {});
    assert.deepEqual(Object.keys(e), ['userPromptTransformed', 'preToolUse', 'postToolUse', 'sessionEnd']);
    assert.deepEqual(e.postToolUse, { type: 'command', command: 'pasteshield hook copilot postToolUse', timeoutSec: 30 });
    assert.equal(e.preToolUse.matcher, 'create|edit|str_replace_editor|apply_patch');
    assert.equal(hook.copilotEntries('x', { restoreShell: true }).preToolUse.matcher, 'create|edit|str_replace_editor|apply_patch|bash|powershell');
  });
});

test.describe('Gemini CLI events (#81)', function () {
  function gemini(name, fields, opts) {
    return hook.handleHookEvent(Object.assign({ session_id: 'gem-1', cwd: '/repo', hook_event_name: name }, fields),
      Object.assign({ host: 'gemini' }, opts));
  }

  test('AfterTool replaces output with secrets by its masked copy; BeforeTool restores writes and replacements', function () {
    return withAgentDir(function () {
      var out = gemini('AfterTool', { tool_name: 'read_file', tool_input: { file_path: '.env' },
        tool_response: { llmContent: ENV_FILE, returnDisplay: ENV_FILE } });
      assert.equal(out.decision, 'deny');
      assert.match(out.reason, /^OPENAI_API_KEY=<OPENAI_KEY_2>\nNOTE=<OPENAI_KEY_1> is a literal\n\n\n\[PasteShield masked 1 secret \(OPENAI_KEY\) in this read_file output\./);
      assert.equal(out.systemMessage, 'PasteShield masked 1 secret (OPENAI_KEY) in read_file output.');
      var parts = gemini('AfterTool', { tool_name: 'mcp_s_t', tool_response: { llmContent: [{ text: 'k=' + OPENAI }] } });
      assert.match(parts.reason, /^\[\{"text":"k=<OPENAI_KEY_2>"\}\]/);
      assert.equal(gemini('AfterTool', { tool_name: 'glob', tool_response: { llmContent: 'a.js' } }), null);
      assert.equal(gemini('AfterTool', { tool_name: 'glob' }), null);
      var echo = gemini('AfterTool', { tool_name: 'write_file', tool_response: { llmContent: 'Wrote x:\nk=' + OPENAI } });
      assert.match(echo.reason, /^Wrote x:\nk=<OPENAI_KEY_2>\n\n\[The write_file call succeeded\. PasteShield masked/);

      var w = gemini('BeforeTool', { tool_name: 'write_file', tool_input: { file_path: 'x', content: '<OPENAI_KEY_2>' } });
      assert.deepEqual(w, { hookSpecificOutput: { hookEventName: 'BeforeTool', tool_input: { file_path: 'x', content: OPENAI } } });
      assert.equal(gemini('BeforeTool', { tool_name: 'replace', tool_input: { new_string: 'v=<OPENAI_KEY_2>' } }).hookSpecificOutput.tool_input.new_string, 'v=' + OPENAI);
      var shell = { tool_name: 'run_shell_command', tool_input: { command: 'echo <OPENAI_KEY_2>' } };
      assert.equal(gemini('BeforeTool', shell), null);
      assert.equal(gemini('BeforeTool', shell, { restoreShell: true }).hookSpecificOutput.tool_input.command, 'echo ' + OPENAI);
      assert.equal(gemini('BeforeTool', { tool_name: 'write_file', tool_input: { content: '<OPENAI_KEY_7>' } }), null);
    });
  });

  test('BeforeAgent stops a prompt with a secret with a masked copy; SessionEnd deletes the vault', function () {
    return withAgentDir(function (dir) {
      var out = gemini('BeforeAgent', { prompt: 'deploy with ' + GITHUB });
      assert.equal(out.decision, 'deny');
      assert.match(out.reason, /stopped this prompt[\s\S]*\n\ndeploy with <GITHUB_[A-Z_]+_1>$/);
      assert.equal(out.reason.indexOf(GITHUB), -1);
      assert.equal(gemini('BeforeAgent', { prompt: 'hi' }), null);
      assert.equal(gemini('BeforeAgent', {}), null);
      assert.equal(gemini('SessionEnd', { reason: 'exit' }), null);
      assert.ok(!fs.existsSync(path.join(dir, 'gem-1.json')));
      assert.equal(gemini('Notification', {}), null);
    });
  });

  test('BeforeAgent stops a prompt whose @ files, folders or name matches hold secrets, as Gemini CLI parses them (#139)', function () {
    return withAgentDir(function () {
      var cwd = tmp('gem-mention');
      h.writeTree(cwd, {
        'deploy/config.yml': 'openai_key: ' + OPENAI + '\n',
        'clean.txt': 'nothing secret here',
        'my notes.md': 'token ' + GITHUB,
        'blob.bin': h.BINARY_HEAD + OPENAI,
        'utf16.txt': Buffer.from('\ufeffkey ' + OPENAI + '\n', 'utf16le'),
        'odd.env': h.BINARY_HEAD,
        'node_modules/pkg/k.txt': OPENAI,
        'many/.keep': ''
      });
      function ask(prompt, fields) {
        return gemini('BeforeAgent', Object.assign({ cwd: cwd, prompt: prompt }, fields));
      }
      function lines(out) {
        return out.reason.split('\n').filter(function (l) { return l.indexOf('- ') === 0; });
      }
      var out = ask('why does the deploy fail? see @deploy/config.yml');
      assert.equal(out.decision, 'deny');
      assert.match(out.reason, /^PasteShield stopped this prompt: Gemini CLI would send these @ files/);
      assert.deepEqual(lines(out), ['- deploy/config.yml: 1 secret (OPENAI_KEY)']);
      assert.deepEqual(lines(ask('see @utf16.txt and @odd.env')), ['- utf16.txt: 1 secret (OPENAI_KEY)', '- odd.env: not readable as text'], '#220');
      assert.match(out.reason, /PasteShield masks what its read_file tool returns\.$/);
      assert.equal(out.reason.indexOf(OPENAI), -1);

      ['explain @clean.txt.', 'see @blob.bin', 'literal \\@deploy/config.yml', 'about @../nofile', 'odd @x*y', 'hi @', 'see @"" now']
        .forEach(function (p) { assert.equal(ask(p), null, p); });
      assert.equal(ask('hi', { cwd: '' }), null);
      assert.deepEqual(lines(ask('look at @deploy and @"my notes.md", again @my\\ notes.md')),
        ['- deploy/config.yml: 1 secret (OPENAI_KEY)', '- my notes.md: 1 secret (GITHUB_TOKEN)']);
      assert.deepEqual(lines(ask('what about @config.yml?')), ['- deploy/config.yml: 1 secret (OPENAI_KEY)']);
      assert.deepEqual(lines(ask('mail me@config.yml')), ['- deploy/config.yml: 1 secret (OPENAI_KEY)']);

      var both = ask('deploy with ' + GITHUB + ' and @deploy/config.yml');
      assert.match(both.reason, /^PasteShield stopped this prompt: it contains 1 secret[^\n]*\. Gemini CLI would send/);
      assert.match(both.reason, /\n\ndeploy with <GITHUB_[A-Z_]+_\d+> and @deploy\/config\.yml$/);

      for (var i = 0; i <= 500; i++) fs.writeFileSync(path.join(cwd, 'many', 'f' + i + '.txt'), 'x');
      assert.deepEqual(lines(ask('read @many')), ['- many: more than 500 files, not checked']);
      assert.deepEqual(lines(ask('read @f')), ['- f: more than 500 files, not checked']);
      fs.writeFileSync(path.join(cwd, 'deploy', 'huge.log'), Buffer.alloc(20 * 1024 * 1024, 120));
      assert.equal(lines(ask('read @deploy')).pop(), '- deploy: more than 20 MB in all, not checked');
    });
  });

  test('BeforeAgent skips @ files over 20 MB, which Gemini CLI never sends, even at 2 GiB or more (#142)', function () {
    return withAgentDir(function () {
      var cwd = tmp('gem-big');
      h.writeTree(cwd, { 'models/weights.bin': '', 'data/big.csv': '', 'data/.env': 'OPENAI_API_KEY=' + OPENAI + '\n' });
      // Sparse files: no disk space used.
      fs.truncateSync(path.join(cwd, 'models', 'weights.bin'), 2200 * 1024 * 1024);
      fs.truncateSync(path.join(cwd, 'data', 'big.csv'), 21 * 1024 * 1024);
      function ask(prompt) {
        return gemini('BeforeAgent', { cwd: cwd, prompt: prompt });
      }
      assert.equal(ask('what does @models contain'), null);
      assert.equal(ask('read @models/weights.bin'), null);
      var out = ask('summarize @data');
      assert.equal(out.decision, 'deny');
      assert.deepEqual(out.reason.split('\n').filter(function (l) { return l.indexOf('- ') === 0; }), ['- data/.env: 1 secret (OPENAI_KEY)']);
    });
  });

  test('geminiEntries use matcher groups: writes restored, reading tools and MCP tools masked', function () {
    var e = hook.geminiEntries('pasteshield hook gemini', {});
    assert.deepEqual(Object.keys(e), ['BeforeAgent', 'BeforeTool', 'AfterTool', 'SessionEnd']);
    assert.deepEqual(e.BeforeAgent, { hooks: [{ type: 'command', name: 'pasteshield', command: 'pasteshield hook gemini' }] });
    assert.equal(e.BeforeTool.matcher, 'write_file|replace');
    assert.match('mcp_github_get_file', new RegExp('^(?:' + e.AfterTool.matcher + ')$'));
    assert.equal(hook.geminiEntries('x', { restoreShell: true }).BeforeTool.matcher, 'write_file|replace|run_shell_command');
  });
});

test.describe('OpenAI Codex CLI events (#93)', function () {
  function codex(name, fields, opts) {
    return hook.handleHookEvent(Object.assign({ session_id: 'cdx-1', turn_id: 't1', cwd: '/repo', hook_event_name: name, model: 'gpt-5' }, fields),
      Object.assign({ host: 'codex' }, opts));
  }

  test('PostToolUse replaces output with secrets by a block carrying the masked copy; clean output passes', function () {
    return withAgentDir(function () {
      var out = codex('PostToolUse', { tool_name: 'Bash', tool_use_id: 'c1', tool_input: { command: 'cat .env' }, tool_response: ENV_FILE });
      assert.equal(out.decision, 'block');
      assert.match(out.reason, /^OPENAI_API_KEY=<OPENAI_KEY_2>\nNOTE=<OPENAI_KEY_1> is a literal\n\n\n\[PasteShield masked 1 secret \(OPENAI_KEY\) in this Bash output\./);
      assert.equal(out.reason.indexOf(OPENAI), -1);
      assert.equal(out.systemMessage, 'PasteShield masked 1 secret (OPENAI_KEY) in Bash output.');
      var mcp = codex('PostToolUse', { tool_name: 'mcp__fs__read', tool_response: { content: [{ type: 'text', text: 'k=' + OPENAI }] } });
      assert.match(mcp.reason, /^\{"content":\[\{"type":"text","text":"k=<OPENAI_KEY_2>"\}\]\}/);
      var patch = codex('PostToolUse', { tool_name: 'apply_patch', tool_response: 'Success. k=' + OPENAI });
      assert.match(patch.reason, /\n\n\[The apply_patch call succeeded\. PasteShield masked/);
      assert.equal(codex('PostToolUse', { tool_name: 'Bash', tool_response: 'ok' }), null);
      assert.equal(codex('PostToolUse', { tool_name: 'Bash' }), null);
    });
  });

  test('PreToolUse restores apply_patch through updatedInput with allow; Bash only with --restore-shell', function () {
    return withAgentDir(function () {
      codex('PostToolUse', { tool_name: 'Bash', tool_response: 'k=' + OPENAI });
      var patchText = '*** Begin Patch\n*** Add File: .env\n+OPENAI_API_KEY=<OPENAI_KEY_1>\n*** End Patch';
      var out = codex('PreToolUse', { tool_name: 'apply_patch', tool_use_id: 'c2', tool_input: { command: patchText } });
      assert.deepEqual(out, { hookSpecificOutput: {
        hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { command: patchText.replace('<OPENAI_KEY_1>', OPENAI) }
      } });
      var shell = { tool_name: 'Bash', tool_input: { command: 'echo <OPENAI_KEY_1>' } };
      assert.equal(codex('PreToolUse', shell), null);
      assert.equal(codex('PreToolUse', shell, { restoreShell: true }).hookSpecificOutput.updatedInput.command, 'echo ' + OPENAI);
      assert.equal(codex('PreToolUse', { tool_name: 'mcp__fs__write', tool_input: { text: '<OPENAI_KEY_1>' } }), null);
      assert.equal(codex('PreToolUse', { tool_name: 'apply_patch', tool_input: { command: 'no placeholders' } }), null);
      // An unknown placeholder is named for the model, never invented, and the call runs unchanged.
      assert.deepEqual(codex('PreToolUse', { tool_name: 'apply_patch', tool_input: { command: '+x=<OPENAI_KEY_9>' } }), { hookSpecificOutput: {
        hookEventName: 'PreToolUse', additionalContext: 'PasteShield has no saved value for <OPENAI_KEY_9> in this session; they are written as they are.'
      } });
    });
  });

  test('UserPromptSubmit stops a prompt with a secret with a masked copy; SessionEnd deletes the vault', function () {
    return withAgentDir(function (dir) {
      var out = codex('UserPromptSubmit', { prompt: 'deploy with ' + GITHUB });
      assert.equal(out.decision, 'block');
      assert.match(out.reason, /stopped this prompt[\s\S]*\n\ndeploy with <GITHUB_[A-Z_]+_1>$/);
      assert.equal(out.reason.indexOf(GITHUB), -1);
      assert.equal(codex('UserPromptSubmit', { prompt: 'hi' }), null);
      assert.ok(fs.existsSync(path.join(dir, 'cdx-1.json')));
      assert.equal(codex('SessionEnd', { reason: 'other' }), null);
      assert.ok(!fs.existsSync(path.join(dir, 'cdx-1.json')));
      assert.equal(codex('Stop', {}), null);
    });
  });

  test('UserPromptSubmit checks only the prompt text: Codex @ inserts a path, and no Codex reply names Gemini (#141)', function () {
    return withAgentDir(function () {
      var cwd = tmp('cdx-mention');
      h.writeTree(cwd, { '.env': 'OPENAI_KEY=' + OPENAI + '\n', 'src/k.txt': OPENAI });
      for (var prompt of ['explain @.env, which vars are unused?', 'see @src', 'see @k.t']) {
        assert.equal(codex('UserPromptSubmit', { cwd: cwd, prompt: prompt }), null, prompt);
      }
      var out = codex('UserPromptSubmit', { cwd: cwd, prompt: 'explain @.env with ' + GITHUB });
      assert.equal(out.decision, 'block');
      assert.match(out.reason, /^PasteShield stopped this prompt: it contains 1 secret \(GITHUB_TOKEN\)\. Send this masked copy/);
      assert.ok(out.reason.endsWith('\n\nexplain @.env with <GITHUB_TOKEN_1>'));
      assert.doesNotMatch(out.reason, /Gemini|read_file|\\@/);
    });
  });

  test('codexEntries use matcher groups: patches restored, shell, patch and MCP output masked, SessionEnd within 3 s', function () {
    var e = hook.codexEntries('pasteshield hook codex', {});
    assert.deepEqual(Object.keys(e), ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SessionEnd']);
    assert.deepEqual(e.UserPromptSubmit, { hooks: [{ type: 'command', command: 'pasteshield hook codex', timeout: 30 }] });
    assert.equal(e.PreToolUse.matcher, 'apply_patch');
    assert.equal(e.SessionEnd.hooks[0].timeout, 3);
    ['Bash', 'apply_patch', 'mcp__github__get_file'].forEach(function (name) {
      assert.match(name, new RegExp('^(?:' + e.PostToolUse.matcher + ')$'));
    });
    assert.equal(hook.codexEntries('x', { restoreShell: true }).PreToolUse.matcher, 'apply_patch|Bash');
  });
});

test('a command that prints one bare password is masked for every agent whose hooks see output (#181)', async function () {
  var input = { command: 'security find-generic-password -s app -w' };
  await withAgentDir(function () {
    var run = { stdout: 'letmein\n', stderr: 'keychain unlocked', interrupted: false };
    var out = hook.handleHookEvent(claude('PostToolUse', { tool_name: 'Bash', tool_input: input, tool_response: run }), {});
    assert.deepEqual(out.hookSpecificOutput.updatedToolOutput, Object.assign({}, run, { stdout: '<ENV_SECRET_1>\n' }));
    out = hook.handleHookEvent({ sessionId: 's', toolName: 'bash', toolArgs: JSON.stringify(input), toolResult: { textResultForLlm: 'letmein\n<exited with exit code 0>' } }, { host: 'copilot', event: 'postToolUse' });
    assert.equal(out.modifiedResult.textResultForLlm, '<ENV_SECRET_1>\n<exited with exit code 0>');
    out = hook.handleHookEvent({ session_id: 'g', hook_event_name: 'AfterTool', tool_name: 'run_shell_command', tool_input: input, tool_response: { llmContent: 'Output: letmein' } }, { host: 'gemini' });
    assert.match(JSON.stringify(out), /Output: <ENV_SECRET_1>/);
    assert.doesNotMatch(JSON.stringify(out), /letmein/);
    out = hook.handleHookEvent({ session_id: 'c', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: input, tool_response: 'letmein' }, { host: 'codex' });
    assert.match(JSON.stringify(out), /<ENV_SECRET_1>/);
    assert.doesNotMatch(JSON.stringify(out), /letmein/);
  });
  var hooks = require('../bin/pasteshield-opencode').createHooks(Core, { fs: fs, path: path, agentDir: tmp('opencode-bare'), restoreShell: false });
  var result = { output: 'letmein' };
  await hooks['tool.execute.after']({ tool: 'bash', sessionID: 'o', args: input }, result);
  assert.match(result.output, /^<ENV_SECRET_1>\n/);
  var part = { type: 'tool', state: { input: input, output: 'letmein' } };
  await hooks['experimental.chat.messages.transform']({}, { messages: [{ info: { sessionID: 'o' }, parts: [part, { type: 'tool', state: { output: 'ok' } }] }] });
  assert.equal(part.state.output, '<ENV_SECRET_1>');
});

test.describe('OpenCode plugin (#94)', function () {
  var opencode = require('../bin/pasteshield-opencode');
  var nodePath = require('node:path');

  function plugin(dir, restoreShell) {
    return opencode.createHooks(Core, { fs: fs, path: nodePath, agentDir: dir, restoreShell: restoreShell });
  }

  test('prompts and tool output are masked, file edits get the real values back, and the vault outlives a restart', async function () {
    var dir = tmp('opencode');
    var p = plugin(dir);
    var parts = [{ type: 'text', text: 'deploy with ' + GITHUB }, { type: 'file', url: 'file:///x' }, null];
    await p['chat.message']({ sessionID: 'oc-1' }, { parts: parts });
    assert.equal(parts[0].text, 'deploy with <GITHUB_TOKEN_1>');
    await p['chat.message']({ sessionID: 'oc-1' }, {});

    var out = { title: 'cat', output: ENV_FILE, metadata: {} };
    await p['tool.execute.after']({ tool: 'bash', sessionID: 'oc-1' }, out);
    assert.equal(out.output, 'OPENAI_API_KEY=<OPENAI_KEY_2>\nNOTE=<OPENAI_KEY_1> is a literal\n\n\n' +
      '[PasteShield masked 1 secret in this output. Use the <NAME_N> placeholders as they are: file edits get the real values back automatically.]');
    var two = { output: OPENAI + ' ' + 'sk-proj-EXAMPLE000000000000000000000002' };
    await p['tool.execute.after']({ tool: 'read', sessionID: 'oc-1' }, two);
    assert.match(two.output, /masked 2 secrets/);
    var clean = { output: 'nothing here' };
    await p['tool.execute.after']({ tool: 'read', sessionID: 'oc-1' }, clean);
    assert.equal(clean.output, 'nothing here');
    var notText = { output: { raw: OPENAI } };
    await p['tool.execute.after']({ tool: 'mcp', sessionID: 'oc-1' }, notText);
    assert.deepEqual(notText.output, { raw: OPENAI });

    // A new plugin instance (OpenCode restarted) reads the same 0600 vault.
    assert.equal(fs.statSync(path.join(dir, 'oc-1.json')).mode & 0o777, 0o600);
    var again = plugin(dir);
    var args = { filePath: '/repo/<OPENAI_KEY_2>.env', content: 'k=<OPENAI_KEY_2>', lines: ['<GITHUB_TOKEN_1>', 3] };
    await again['tool.execute.before']({ tool: 'write', sessionID: 'oc-1' }, { args: args });
    assert.deepEqual(args, { filePath: '/repo/<OPENAI_KEY_2>.env', content: 'k=' + OPENAI, lines: [GITHUB, 3] });
    var shell = { command: 'echo <OPENAI_KEY_2>' };
    await again['tool.execute.before']({ tool: 'bash', sessionID: 'oc-1' }, { args: shell });
    assert.equal(shell.command, 'echo <OPENAI_KEY_2>');
    await plugin(dir, true)['tool.execute.before']({ tool: 'bash', sessionID: 'oc-1' }, { args: shell });
    assert.equal(shell.command, 'echo ' + OPENAI);
    await again['tool.execute.before']({ tool: 'edit', sessionID: 'oc-1' }, { args: null });
  });

  test('the history sent to the model is masked again, tool inputs included; deleting the session drops its vault', async function () {
    var dir = tmp('opencode-history');
    var p = plugin(dir);
    var messages = [
      { info: { sessionID: 'oc-2' }, parts: [
        { type: 'text', text: 'key ' + GITHUB },
        { type: 'tool', tool: 'write', state: { status: 'completed', input: { filePath: '/a', content: GITHUB }, output: 'wrote ' + GITHUB } },
        { type: 'tool', tool: 'bash', state: { status: 'error', error: 'x' } },
        { type: 'tool', tool: 'bash' },
        null
      ] },
      { parts: [{ type: 'text', text: 'no session <GITHUB_TOKEN_1> ' + OPENAI }] },
      { info: { sessionID: 'oc-2' } }
    ];
    await p['experimental.chat.messages.transform']({}, { messages: messages });
    await p['experimental.chat.messages.transform']({}, {});
    assert.equal(messages[0].parts[0].text, 'key <GITHUB_TOKEN_1>');
    assert.deepEqual(messages[0].parts[1].state.input, { filePath: '/a', content: '<GITHUB_TOKEN_1>' });
    assert.equal(messages[0].parts[1].state.output, 'wrote <GITHUB_TOKEN_1>');
    assert.equal(messages[1].parts[0].text, 'no session <GITHUB_TOKEN_1> <OPENAI_KEY_1>');
    assert.ok(fs.existsSync(path.join(dir, 'default.json')));

    await p.event({ event: { type: 'session.updated', properties: { info: { id: 'oc-2' } } } });
    await p.event({});
    assert.ok(fs.existsSync(path.join(dir, 'oc-2.json')));
    await p.event({ event: { type: 'session.deleted', properties: { info: { id: 'oc-2' } } } });
    assert.ok(!fs.existsSync(path.join(dir, 'oc-2.json')));
    var args = { content: '<GITHUB_TOKEN_1>' };
    await p['tool.execute.before']({ tool: 'write', sessionID: 'oc-2' }, { args: args });
    assert.equal(args.content, '<GITHUB_TOKEN_1>', 'nothing left to restore');
  });

  test('the bundle OpenCode loads is one ES module with the plugin as its only export', async function () {
    var dir = tmp('opencode-bundle');
    var read = function (f) { return fs.readFileSync(path.join(h.ROOT, f), 'utf8'); };
    var file = path.join(dir, 'pasteshield.mjs');
    fs.writeFileSync(file, opencode.bundle(read('sanitizer-core.js'), read('bin/pasteshield-opencode.js'), true));
    assert.equal(fs.readFileSync(file, 'utf8').indexOf(opencode.HEADER), 0);
    var mod = await import(require('node:url').pathToFileURL(file).href);
    assert.deepEqual(Object.keys(mod), ['PasteShield']);
    var agent = path.join(dir, 'agent');
    await h.withEnv({ PASTESHIELD_AGENT_DIR: agent }, async function () {
      var hooks = await mod.PasteShield({});
      var out = { output: 'k=' + OPENAI };
      await hooks['tool.execute.after']({ tool: 'bash', sessionID: 'b' }, out);
      assert.match(out.output, /^k=<OPENAI_KEY_1>/);
      var args = { command: 'echo <OPENAI_KEY_1>' };
      await hooks['tool.execute.before']({ tool: 'bash', sessionID: 'b' }, { args: args });
      assert.equal(args.command, 'echo ' + OPENAI);
    });
    assert.ok(fs.existsSync(path.join(agent, 'b.json')));
  });
});

test.describe('helpers', function () {
  test('vault file names are safe and per session', function () {
    return h.withEnv({ PASTESHIELD_AGENT_DIR: undefined, HOME: SCRATCH }, function () {
      assert.equal(hook.vaultFileFor('../../etc/x'), path.join(SCRATCH, '.pasteshield', 'agent', '______etc_x.json'));
      assert.equal(path.basename(hook.vaultFileFor('')), 'default.json');
    });
  });

  test('mapStrings keeps paths, names and non-strings', function () {
    var up = function (s) { return s.toUpperCase(); };
    assert.deepEqual(
      hook.mapStrings({ path: 'a', filenames: ['b'], text: 'c', list: ['d', null, 3, true], nested: { type: 'e', content: 'f' } }, up),
      { path: 'a', filenames: ['b'], text: 'C', list: ['D', null, 3, true], nested: { type: 'e', content: 'F' } }
    );
  });

  test('reserveLiteralPlaceholders never lowers a counter and skips known placeholders', function () {
    var vault = Core.createVault();
    vault.sanitize('k=' + GITHUB);
    hook.reserveLiteralPlaceholders(vault, '<GITHUB_TOKEN_1> <DB_URI_3> <DB_URI_2>');
    assert.deepEqual(Object.assign({}, vault.categoryCounters), { GITHUB_TOKEN: 1, DB_URI: 3 });
  });

  test('withLock: one holder at a time, stale locks are broken, a live lock times out', function () {
    var file = path.join(tmp('lock'), 'v.json');
    assert.equal(hook.withLock(file, function () { return fs.existsSync(file + '.lock'); }), true);
    assert.equal(fs.existsSync(file + '.lock'), false);
    fs.mkdirSync(file + '.lock');
    assert.throws(function () { hook.withLock(file, function () {}, 30); }, /vault is locked/);
    var old = new Date(Date.now() - 60000);
    fs.utimesSync(file + '.lock', old, old);
    assert.equal(hook.withLock(file, function () { return 'ran'; }, 0), 'ran');
    assert.throws(function () { hook.withLock(path.join(SCRATCH, 'no', 'such', 'v.json'), function () {}); }, /ENOENT/);
    assert.equal(hook.lockAge(path.join(SCRATCH, 'nothing-here')), 0);
  });

  test('hookFlags reads the action, host and options in any order', function () {
    assert.deepEqual(hook.hookFlags(['install', '--cursor', '--project', '--restore-shell', 'extra']),
      { action: 'install', host: 'cursor', event: '', project: true, restoreShell: true });
    assert.deepEqual(hook.hookFlags(['copilot', '--restore-shell', 'postToolUse']),
      { action: '', host: 'copilot', event: 'postToolUse', project: false, restoreShell: true });
    assert.equal(hook.hookFlags(['install', '--gemini']).host, 'gemini');
    assert.deepEqual(hook.hookFlags(['claude']), { action: '', host: 'claude', event: '', project: false, restoreShell: false });
    assert.equal(hook.hookFlags(['uninstall', '--claude']).action, 'uninstall');
  });

  test('hookCommand: project configs pin the release; user configs prefer a global pasteshield', function () {
    var bin = tmp('bin');
    fs.writeFileSync(path.join(bin, 'pasteshield'), '');
    return h.withEnv({ PATH: '' + path.delimiter + bin }, function () {
      assert.equal(hook.hookCommand('claude', { project: false, restoreShell: true }), 'pasteshield hook claude --restore-shell');
      assert.equal(hook.hookCommand('cursor', { project: true }), PINNED + ' hook cursor');
    }).then(function () {
      return h.withEnv({ PATH: undefined }, function () {
        assert.equal(hook.hookCommand('claude', {}), PINNED + ' hook claude');
      });
    });
  });

  test('updateConfig keeps foreign hooks and odd shapes as they are', function () {
    var config = { hooks: { Stop: 'not-a-list', PreToolUse: [null, { matcher: 'X' }, { hooks: [{ command: 'pasteshield hook claude' }] }] } };
    assert.deepEqual(hook.updateConfig(config, 'claude', null), { hooks: { Stop: 'not-a-list', PreToolUse: [null, { matcher: 'X' }] } });
    assert.deepEqual(hook.updateConfig({ version: 2, hooks: { beforeReadFile: [{}, { command: 'pasteshield@1.0.0 hook cursor' }] } }, 'cursor', null),
      { version: 2, hooks: { beforeReadFile: [{}] } });
    assert.deepEqual(hook.updateConfig({ hooks: { Stop: { odd: true } } }, 'claude', { Stop: { hooks: [] } }), { hooks: { Stop: [{ odd: true }, { hooks: [] }] } });
  });
});

test.describe('pasteshield hook (command)', function () {
  function run(argv, stdin) {
    return h.withStdin(stdin === undefined ? '' : stdin, function () {
      return h.captureOutput(function () {
        var cli = require('../bin/pasteshield-cli');
        return hook.runHook(cli.parseArgs(argv));
      });
    });
  }

  test('answers one event from stdin as one JSON line, and nothing when there is nothing to say', function () {
    return withAgentDir(async function () {
      var r = await run(['hook', 'claude'], JSON.stringify(claude('UserPromptSubmit', { prompt: GITHUB })));
      assert.equal(r.result, 0);
      assert.equal(JSON.parse(r.stdout).decision, 'block');
      var quiet = await run(['hook'], 'null');
      assert.deepEqual([quiet.result, quiet.stdout], [0, '']);
      var bad = await run(['hook', 'claude'], 'not json');
      assert.equal(bad.result, 2);
      assert.match(bad.stderr, /expected one JSON hook event on stdin/);
    });
  });

  test('an unreadable @ file or folder is skipped and the pasted key is still stopped; any other failure exits 2, never 1 (#140)',
    { skip: process.getuid && process.getuid() === 0 ? 'root reads mode-000 files' : false }, function () {
      return withAgentDir(async function () {
        var cwd = tmp('unreadable');
        h.writeTree(cwd, { 'pgdata/base/k.txt': OPENAI, 'secret.txt': OPENAI, 'src/app.js': 'ok' });
        fs.chmodSync(path.join(cwd, 'pgdata'), 0);
        fs.chmodSync(path.join(cwd, 'secret.txt'), 0);
        var prompt = 'why does ' + GITHUB + ' fail? ask ops@example.com, see @pgdata and @secret.txt';
        try {
          for (var host of ['claude', 'gemini', 'codex']) {
            var event = { hook_event_name: host === 'gemini' ? 'BeforeAgent' : 'UserPromptSubmit', session_id: 's-' + host, cwd: cwd, prompt: prompt };
            var r = await run(['hook', host], JSON.stringify(event));
            assert.deepEqual([r.result, r.stderr], [0, ''], host);
            var out = JSON.parse(r.stdout);
            assert.equal(out.decision, host === 'gemini' ? 'deny' : 'block', host);
            assert.match(out.reason, /^PasteShield stopped this prompt: it contains 2 secrets \(GITHUB_TOKEN, EMAIL\)\. Send this masked copy/, host);
            assert.ok(out.reason.endsWith('\n\nwhy does <GITHUB_TOKEN_1> fail? ask <EMAIL_1>, see @pgdata and @secret.txt'), host);
          }
          var fail = fs.readFileSync;
          for (var thrown of [Object.assign(new Error('EIO: i/o error, No such file'), { code: 'EIO' }), new TypeError('x')]) {
            fs.readFileSync = function (f) {
              if (String(f).indexOf(cwd) === 0) throw thrown;
              return fail.apply(fs, arguments);
            };
            try {
              var stopped = await run(['hook', 'gemini'], JSON.stringify({ hook_event_name: 'BeforeAgent', session_id: 'g', cwd: cwd, prompt: 'see @src' }));
            } finally {
              fs.readFileSync = fail;
            }
            assert.deepEqual([stopped.result, stopped.stdout], [2, '']);
            assert.match(stopped.stderr, new RegExp('^\\[PasteShield\\] Stopped: this could not be checked for secrets \\(' + (thrown.code || 'TypeError') + '\\)'));
            assert.doesNotMatch(stopped.stderr, /no such file|can't open/i);
          }
        } finally {
          fs.chmodSync(path.join(cwd, 'pgdata'), 0o755);
          fs.chmodSync(path.join(cwd, 'secret.txt'), 0o644);
        }
      });
    });

  test('install merges into existing settings, is idempotent, and uninstall restores them', function () {
    var home = tmp('home');
    var project = tmp('project');
    var existing = { permissions: { allow: ['Bash(ls)'] }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './mine.sh' }] }] } };
    h.writeTree(project, { '.claude/settings.json': JSON.stringify(existing) });
    return h.withEnv({ HOME: home, PATH: '' }, function () {
      return h.withReplaced(process, 'cwd', function () { return project; }, async function () {
        var settings = path.join(project, '.claude', 'settings.json');
        var first = await run(['hook', 'install', '--claude', '--project']);
        assert.equal(first.result, 0);
        var recommendations = path.join(project, '.vscode', 'extensions.json');
        assert.match(first.stdout, new RegExp('\\[PasteShield\\] Recommended the VS Code extension to teammates: ' + recommendations.replace(/[.\\]/g, '\\$&') + '\\n$'), '#146');
        assert.deepEqual(JSON.parse(fs.readFileSync(recommendations, 'utf8')).recommendations, ['craftleaf-studio.pasteshield-ai-secret-sanitizer']);
        var once = fs.readFileSync(settings, 'utf8');
        var r = await run(['hook', 'install', '--claude', '--project']);
        assert.match(r.stdout, /Installed the agent hooks in .*settings\.json/);
        assert.equal(fs.readFileSync(settings, 'utf8'), once, 'idempotent');
        var parsed = JSON.parse(once);
        assert.deepEqual(parsed.permissions, existing.permissions);
        assert.deepEqual(parsed.hooks.PreToolUse[0], existing.hooks.PreToolUse[0]);
        assert.deepEqual(parsed.hooks.PreToolUse[1], { matcher: 'Edit|MultiEdit|Write|NotebookEdit', hooks: [{ type: 'command', command: PINNED + ' hook claude' }] });
        assert.equal(parsed.hooks.PostToolUse[0].matcher, hook.CLAUDE_MASK_MATCHER);
        assert.deepEqual(Object.keys(parsed.hooks).sort(), ['PostToolUse', 'PreToolUse', 'SessionEnd', 'UserPromptSubmit']);

        await run(['hook', 'install', '--claude', '--project', '--restore-shell']);
        var shell = JSON.parse(fs.readFileSync(settings, 'utf8')).hooks.PreToolUse;
        assert.equal(shell.length, 2);
        assert.equal(shell[1].matcher, 'Edit|MultiEdit|Write|NotebookEdit|Bash');
        assert.equal(shell[1].hooks[0].command, PINNED + ' hook claude --restore-shell');

        r = await run(['hook', 'uninstall', '--claude', '--project']);
        assert.match(r.stdout, /Removed the agent hooks from/);
        assert.doesNotMatch(r.stdout, /Recommended/);
        assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), existing);

        await run(['hook', 'install', '--cursor']);
        var cursorFile = path.join(home, '.cursor', 'hooks.json');
        assert.deepEqual(JSON.parse(fs.readFileSync(cursorFile, 'utf8')), {
          version: 1,
          hooks: { beforeSubmitPrompt: [{ command: PINNED + ' hook cursor' }], beforeReadFile: [{ command: PINNED + ' hook cursor' }] }
        });
        await run(['hook', 'uninstall', '--cursor']);
        assert.deepEqual(JSON.parse(fs.readFileSync(cursorFile, 'utf8')), { version: 1 });
        await run(['hook', 'install', '--claude']);
        assert.ok(fs.existsSync(path.join(home, '.claude', 'settings.json')));

        // Copilot CLI: a file of PasteShield's own in the hooks folder, removed again on uninstall (#81)
        var copilotFile = path.join(home, '.copilot', 'hooks', 'pasteshield.json');
        await h.withEnv({ COPILOT_HOME: undefined }, function () { return run(['hook', 'install', '--copilot']); });
        var cop = JSON.parse(fs.readFileSync(copilotFile, 'utf8'));
        assert.equal(cop.version, 1);
        assert.deepEqual(cop.hooks.postToolUse, [{ type: 'command', command: PINNED + ' hook copilot postToolUse', timeoutSec: 30 }]);
        await h.withEnv({ COPILOT_HOME: undefined }, function () { return run(['hook', 'install', '--copilot']); });
        assert.equal(JSON.parse(fs.readFileSync(copilotFile, 'utf8')).hooks.postToolUse.length, 1, 'idempotent');
        await h.withEnv({ COPILOT_HOME: undefined }, function () { return run(['hook', 'uninstall', '--copilot']); });
        assert.ok(!fs.existsSync(copilotFile));
        var copilotHome = path.join(home, 'cop-home');
        await h.withEnv({ COPILOT_HOME: copilotHome }, function () { return run(['hook', 'install', '--copilot']); });
        assert.ok(fs.existsSync(path.join(copilotHome, 'hooks', 'pasteshield.json')));
        await run(['hook', 'install', '--copilot', '--project']);
        assert.ok(fs.existsSync(path.join(process.cwd(), '.github', 'hooks', 'pasteshield.json')));

        // Gemini CLI: merged into settings.json next to the user's own settings
        var geminiFile = path.join(home, '.gemini', 'settings.json');
        fs.mkdirSync(path.dirname(geminiFile), { recursive: true });
        fs.writeFileSync(geminiFile, JSON.stringify({ theme: 'Dracula' }));
        await run(['hook', 'install', '--gemini', '--restore-shell']);
        var gem = JSON.parse(fs.readFileSync(geminiFile, 'utf8'));
        assert.equal(gem.theme, 'Dracula');
        assert.equal(gem.hooks.BeforeTool[0].matcher, 'write_file|replace|run_shell_command');
        assert.equal(gem.hooks.AfterTool[0].hooks[0].command, PINNED + ' hook gemini --restore-shell');
        await run(['hook', 'uninstall', '--gemini']);
        assert.deepEqual(JSON.parse(fs.readFileSync(geminiFile, 'utf8')), { theme: 'Dracula' });

        // Codex CLI: $CODEX_HOME/hooks.json (default ~/.codex), created and removed again; a user file keeps its own hooks (#93)
        var codexFile = path.join(home, '.codex', 'hooks.json');
        r = await h.withEnv({ CODEX_HOME: undefined }, function () { return run(['hook', 'install', '--codex']); });
        assert.match(r.stdout, /open \/hooks in Codex and trust the PasteShield entries/);
        var cdx = JSON.parse(fs.readFileSync(codexFile, 'utf8'));
        assert.deepEqual(Object.keys(cdx), ['hooks']);
        assert.deepEqual(cdx.hooks.PostToolUse, [{ matcher: 'Bash|apply_patch|mcp__.*', hooks: [{ type: 'command', command: PINNED + ' hook codex', timeout: 30 }] }]);
        r = await h.withEnv({ CODEX_HOME: undefined }, function () { return run(['hook', 'uninstall', '--codex']); });
        assert.doesNotMatch(r.stdout, /trust/);
        assert.ok(!fs.existsSync(codexFile));
        var codexHome = path.join(home, 'codex-home');
        var mine = JSON.stringify({ description: 'mine', hooks: { Stop: [{ hooks: [{ type: 'command', command: './stop.sh' }] }] } }, null, 2) + '\n';
        h.writeTree(codexHome, { 'hooks.json': mine });
        await h.withEnv({ CODEX_HOME: codexHome }, function () { return run(['hook', 'install', '--codex', '--restore-shell']); });
        var merged = JSON.parse(fs.readFileSync(path.join(codexHome, 'hooks.json'), 'utf8'));
        assert.equal(merged.hooks.PreToolUse[0].matcher, 'apply_patch|Bash');
        assert.equal(merged.hooks.Stop.length, 1);
        await h.withEnv({ CODEX_HOME: codexHome }, function () { return run(['hook', 'uninstall', '--codex']); });
        assert.equal(fs.readFileSync(path.join(codexHome, 'hooks.json'), 'utf8'), mine, 'byte-identical after uninstall');
        await run(['hook', 'install', '--codex', '--project']);
        assert.ok(fs.existsSync(path.join(process.cwd(), '.codex', 'hooks.json')));

        // OpenCode: one bundled plugin file in its plugins folder, removed again; a file that is not ours is left alone (#94)
        var ocFile = path.join(home, '.config', 'opencode', 'plugins', 'pasteshield.js');
        r = await h.withEnv({ XDG_CONFIG_HOME: undefined }, function () { return run(['hook', 'install', '--opencode']); });
        assert.match(r.stdout, /Installed the OpenCode plugin in .*pasteshield\.js; restart OpenCode/);
        assert.equal(fs.readFileSync(ocFile, 'utf8').indexOf('// PasteShield for OpenCode'), 0);
        assert.match(fs.readFileSync(ocFile, 'utf8'), /restoreShell: false/);
        r = await h.withEnv({ XDG_CONFIG_HOME: undefined }, function () { return run(['hook', 'uninstall', '--opencode']); });
        assert.match(r.stdout, /Removed the OpenCode plugin from/);
        assert.deepEqual(fs.readdirSync(path.dirname(ocFile)), []);
        var xdg = path.join(home, 'xdg');
        await h.withEnv({ XDG_CONFIG_HOME: xdg }, function () { return run(['hook', 'install', '--opencode', '--restore-shell']); });
        assert.match(fs.readFileSync(path.join(xdg, 'opencode', 'plugins', 'pasteshield.js'), 'utf8'), /restoreShell: true/);
        var ocProject = path.join(process.cwd(), '.opencode', 'plugins', 'pasteshield.js');
        h.writeTree(process.cwd(), { '.opencode/plugins/pasteshield.js': 'export const Mine = async () => ({});\n' });
        r = await run(['hook', 'install', '--opencode', '--project']);
        assert.equal(r.result, 1);
        assert.match(r.stderr, /Left .*pasteshield\.js unchanged: it is not the PasteShield plugin/);
        assert.equal(fs.readFileSync(ocProject, 'utf8'), 'export const Mine = async () => ({});\n');
        r = await run(['hook', 'opencode'], '{}');
        assert.equal(r.result, 1);
        assert.match(r.stderr, /OpenCode runs PasteShield as a plugin/);
      });
    });
  });

  test('install refuses a missing agent and leaves broken or non-object configs unchanged', function () {
    var project = tmp('broken');
    h.writeTree(project, { '.claude/settings.json': '{ broken', '.cursor/hooks.json': '[]' });
    return h.withReplaced(process, 'cwd', function () { return project; }, async function () {
      var r = await run(['hook', 'install']);
      assert.equal(r.result, 1);
      assert.match(r.stderr, /Choose the agent: `pasteshield hook install --claude`, `--cursor`, `--copilot`, `--gemini`, `--codex` or `--opencode`/);
      r = await run(['hook', 'install', '--claude', '--project']);
      assert.equal(r.result, 1);
      assert.match(r.stderr, /Left .*settings\.json unchanged: it is not valid JSON/);
      assert.equal(fs.existsSync(path.join(project, '.vscode')), false, 'no recommendation when the install failed (#146)');
      r = await run(['hook', 'install', '--copilot', '--project', '--no-editor-recommendation']);
      assert.equal(r.result, 0);
      assert.equal(fs.existsSync(path.join(project, '.vscode')), false, 'opted out (#146)');
      assert.equal(fs.readFileSync(path.join(project, '.claude', 'settings.json'), 'utf8'), '{ broken');
      r = await run(['hook', 'uninstall', '--cursor', '--project']);
      assert.match(r.stderr, /not a JSON object/);
      fs.writeFileSync(path.join(project, '.cursor', 'hooks.json'), 'null');
      assert.equal((await run(['hook', 'install', '--cursor', '--project'])).result, 1);
    });
  });

  test('the real binary handles a Claude Code event end to end', function () {
    var agent = tmp('e2e-agent');
    var res = h.runCli(['hook', 'claude'], {
      env: { PASTESHIELD_AGENT_DIR: agent },
      input: JSON.stringify(claude('PostToolUse', { tool_name: 'Bash', tool_response: { stdout: GITHUB, stderr: '' } }))
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(JSON.parse(res.stdout).hookSpecificOutput.updatedToolOutput.stdout, '<GITHUB_TOKEN_1>');
  });
});

test.describe('Claude Code plugin (#64)', function () {
  function readJson(file) { return JSON.parse(fs.readFileSync(path.join(h.ROOT, file), 'utf8')); }

  test('.claude-plugin/hooks.json is what the installer would write, and the marketplace lists the plugin at the repo root', function () {
    var plugin = readJson('.claude-plugin/plugin.json');
    assert.deepEqual(readJson(plugin.hooks), hook.pluginHooks());
    var market = readJson('.claude-plugin/marketplace.json');
    assert.equal(plugin.version, Core.VERSION);
    assert.equal(market.plugins.length, 1);
    assert.equal(market.plugins[0].name, plugin.name);
    assert.equal(market.plugins[0].source, './');
    assert.equal(market.plugins[0].version, undefined, 'plugin.json alone carries the version');
  });

  test("the plugin's command runs the plugin's own CLI through a shell", function () {
    var command = hook.pluginHooks().hooks.PostToolUse[0].hooks[0].command;
    var res = require('node:child_process').spawnSync('/bin/sh', ['-c', command], {
      encoding: 'utf8',
      env: Object.assign({}, process.env, { CLAUDE_PLUGIN_ROOT: h.ROOT, PASTESHIELD_AGENT_DIR: tmp('plugin-agent') }),
      input: JSON.stringify(claude('PostToolUse', { tool_name: 'Read', tool_response: { file: { content: 'TOKEN=' + GITHUB } } }))
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(JSON.parse(res.stdout).hookSpecificOutput.updatedToolOutput.file.content, 'TOKEN=<GITHUB_TOKEN_1>');
  });
});

test.describe('Agent plugin manifests (#73 Gemini CLI, #74 Agent Plugins, #75 Cursor)', function () {
  function readJson(file) { return JSON.parse(fs.readFileSync(path.join(h.ROOT, file), 'utf8')); }

  test('Gemini CLI: the extension starts the bundled MCP server in the user\'s workspace and loads GEMINI.md', function () {
    var ext = readJson('gemini-extension.json');
    assert.equal(ext.name, 'pasteshield');
    assert.equal(ext.version, Core.VERSION);
    assert.deepEqual(ext.mcpServers.pasteshield, {
      command: 'node',
      args: ['${extensionPath}/bin/pasteshield-mcp.js'],
      env: { PASTESHIELD_WORKSPACE_ROOT: '${workspacePath}' }
    });
    assert.match(fs.readFileSync(path.join(h.ROOT, ext.contextFileName), 'utf8'), /sanitize_snippet/);
  });

  test('Gemini CLI: the extension ships the hooks hook install --gemini writes; Claude Code, which loads the same file, runs only its SessionEnd (#81)', function () {
    assert.deepEqual(readJson('hooks/hooks.json'), hook.pluginGeminiHooks());
    var events = hook.pluginGeminiHooks().hooks;
    var claudeEvents = Object.keys(hook.pluginHooks().hooks);
    assert.deepEqual(Object.keys(events).filter(function (e) { return claudeEvents.indexOf(e) !== -1; }), ['SessionEnd']);
    assert.equal(events.AfterTool[0].hooks[0].command, 'node "${extensionPath}/bin/pasteshield-cli.js" hook gemini');
    var end = events.SessionEnd[0].hooks[0].command;
    // Each CLI fills in its own variable and leaves the other to the shell, which expands it to nothing.
    [end.replace('${extensionPath}', h.ROOT), end.replace('${CLAUDE_PLUGIN_ROOT}', h.ROOT)].forEach(function (command, i) {
      withAgentDir(function (dir) {
        var vault = path.join(dir, 'end-' + i + '.json');
        fs.writeFileSync(vault, '{}');
        var env = Object.assign({}, process.env, { PASTESHIELD_AGENT_DIR: dir });
        delete env.extensionPath;
        delete env.CLAUDE_PLUGIN_ROOT;
        require('node:child_process').execFileSync('sh', ['-c', command], { env: env, input: JSON.stringify({ session_id: 'end-' + i, hook_event_name: 'SessionEnd' }) });
        assert.equal(fs.existsSync(vault), false, command);
      });
    });
  });

  test('Agent Plugins: plugin.json uses only spec fields and mcp.json declares one stdio server under ${PLUGIN_ROOT}', function () {
    var plugin = readJson('plugin.json');
    var allowed = ['$schema', 'name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords', 'extensions'];
    assert.deepEqual(Object.keys(plugin).filter(function (k) { return allowed.indexOf(k) === -1; }), []);
    assert.match(plugin.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.equal(plugin.version, Core.VERSION);
    assert.deepEqual(Object.keys(plugin.author).filter(function (k) { return ['name', 'email', 'url'].indexOf(k) === -1; }), []);
    var mcpJson = readJson('mcp.json');
    assert.deepEqual(Object.keys(mcpJson).sort(), ['$schema', 'mcpServers']);
    assert.deepEqual(mcpJson.mcpServers.pasteshield, { type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/bin/pasteshield-mcp.js'] });
  });

  test('Copilot CLI: the agent plugin ships the hooks hook install --copilot writes, run from its own CLI (#81)', function () {
    var file = path.join(h.ROOT, 'com.github.copilot/hooks/hooks.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), hook.pluginCopilotHooks());
    var e = hook.pluginCopilotHooks().hooks.postToolUse[0];
    assert.equal(e.command, 'node "${PLUGIN_ROOT}/bin/pasteshield-cli.js" hook copilot postToolUse');
    var flags = hook.hookFlags(e.command.split(' ').slice(2));
    assert.deepEqual([flags.host, flags.event], ['copilot', 'postToolUse']);
  });

  test('Codex: plugin.json points Codex at the hooks hook install --codex writes, not the Gemini hooks/hooks.json (#93)', function () {
    var file = readJson('plugin.json').extensions['com.openai'].hooks;
    assert.match(file, /^\.\//);
    assert.deepEqual(readJson(file), hook.pluginCodexHooks());
    assert.deepEqual(Object.keys(hook.pluginCodexHooks().hooks), Object.keys(hook.codexEntries('x', {})));
    var command = hook.pluginCodexHooks().hooks.PostToolUse[0].hooks[0].command;
    var res = require('node:child_process').spawnSync('/bin/sh', ['-c', command], {
      encoding: 'utf8',
      env: Object.assign({}, process.env, { PLUGIN_ROOT: h.ROOT, PASTESHIELD_AGENT_DIR: tmp('codex-plugin-agent') }),
      input: JSON.stringify({ session_id: 'cdx-p', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_response: 'TOKEN=' + GITHUB })
    });
    assert.equal(res.status, 0, res.stderr);
    var out = JSON.parse(res.stdout);
    assert.equal(out.decision, 'block');
    assert.match(out.reason, /^TOKEN=<GITHUB_TOKEN_1>/);
  });

  test('Codex: the inline com.openai object carries hooks and the interface plugin catalogs require (#111)', function () {
    var plugin = readJson('plugin.json');
    var openai = plugin.extensions['com.openai'];
    assert.deepEqual(Object.keys(openai).sort(), ['hooks', 'interface']);
    var ui = openai.interface;
    ['displayName', 'shortDescription', 'category', 'composerIcon', 'logo'].forEach(function (k) { assert.ok(typeof ui[k] === 'string' && ui[k].trim(), k); });
    assert.equal(ui.longDescription, plugin.description);
    assert.equal(ui.developerName, plugin.author.name);
    assert.equal(ui.websiteURL, plugin.homepage);
    assert.deepEqual(ui.capabilities, ['Read', 'Write']);
    ['privacyPolicyURL', 'termsOfServiceURL'].forEach(function (k) { assert.match(ui[k], /^https:\/\//, k); });
    assert.match(ui.composerIcon, /^\.\/assets\/[^/]+\.svg$/);
    var icon = fs.statSync(path.join(h.ROOT, ui.composerIcon));
    assert.ok(icon.isFile() && icon.size < 50 * 1024, 'composerIcon is a file under 50 KB');
    // Catalog scanners score a declared interface as incomplete unless every asset exists.
    [ui.logo].concat(ui.screenshots).forEach(function (p) { assert.match(p, /^\.\//); assert.ok(fs.statSync(path.join(h.ROOT, p)).isFile(), p); });
    assert.ok(ui.screenshots.length > 0);
  });

  test('Cursor: the plugin points at its own hooks and MCP files, and every path it names exists', function () {
    var plugin = readJson('.cursor-plugin/plugin.json');
    assert.equal(plugin.name, 'pasteshield');
    assert.equal(plugin.version, Core.VERSION);
    [plugin.logo, plugin.hooks, plugin.mcpServers].forEach(function (file) {
      assert.ok(fs.existsSync(path.join(h.ROOT, file)), file);
    });
    assert.deepEqual(readJson(plugin.hooks), hook.pluginCursorHooks());
    assert.deepEqual(Object.keys(hook.pluginCursorHooks().hooks), ['beforeSubmitPrompt', 'beforeReadFile'], 'the events hook install --cursor writes');
    assert.deepEqual(readJson(plugin.mcpServers).mcpServers.pasteshield.args, ['${CURSOR_PLUGIN_ROOT}/bin/pasteshield-mcp.js']);
  });

  test("Cursor: the plugin's hook command runs the plugin's own CLI through a shell", function () {
    var dir = tmp('cursor-plugin');
    fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=' + GITHUB + '\n');
    var command = hook.pluginCursorHooks().hooks.beforeReadFile[0].command;
    var res = require('node:child_process').spawnSync('/bin/sh', ['-c', command], {
      encoding: 'utf8',
      env: Object.assign({}, process.env, { CURSOR_PLUGIN_ROOT: h.ROOT, PASTESHIELD_AGENT_DIR: tmp('cursor-plugin-agent') }),
      input: JSON.stringify(cursor('beforeReadFile', { file_path: path.join(dir, '.env'), content: 'TOKEN=' + GITHUB + '\n' }))
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(JSON.parse(res.stdout).permission, 'deny');
    assert.ok(!res.stdout.includes(GITHUB));
  });
});
