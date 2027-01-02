#!/usr/bin/env node
/**
 * PasteShield CLI — zero-dependency, reversible redaction of API keys & .env secrets for AI
 * Runnable directly via Node.js (`node bin/pasteshield-cli.js`) or Bun (`bun bin/pasteshield-cli.js`).
 *
 * 100% offline processing. Zero npm runtime dependencies. Zero network calls.
 */
'use strict';

var fs = require('fs');
var path = require('path');
var childProcess = require('child_process');
var PasteShieldCore = require('../sanitizer-core');
var EditorRecommendation = require('./editor-recommendation');
var GitDiff = require('./git-diff');

var PLAYGROUND_URL = 'https://963239327.github.io/craftleaf-studio/extensions/pasteshield/';
var PRO_URL = 'https://stardustdemo.gumroad.com/l/pasteshield-pro?utm_source=cli&utm_medium=terminal&utm_campaign=pasteshield_cli';
// Store listings, not a sideloaded .vsix: only store installs count and auto-update (#144)
var EXTENSION_ID = EditorRecommendation.EXTENSION_ID;
var MARKETPLACE_URL = 'https://marketplace.visualstudio.com/items?itemName=' + EXTENSION_ID;
var OPEN_VSX_URL = 'https://open-vsx.org/extension/craftleaf-studio/pasteshield-ai-secret-sanitizer';
var HOOK_MARKER = '# PasteShield zero-cloud staged secret gate';

var SKIP_DIRS = {
  '.git': true,
  'node_modules': true,
  'dist': true,
  'build': true,
  '.next': true,
  'coverage': true,
  'vendor': true
};

function printHelp() {
  var help = [
    'PasteShield v' + PasteShieldCore.VERSION + ' — Redact API Keys & .env Secrets for AI (reversible, offline)',
    '',
    'USAGE:',
    '  pasteshield --mcp                 Start local stdio Model Context Protocol (MCP) server',
    '  pasteshield demo',
    '  pasteshield sanitize [file] [--vault <vault.json>] [--quiet] [--json]',
    '  pasteshield restore  [file] --vault <vault.json> [--quiet]',
    '  pasteshield scan        [paths...] [--git-diff] [--policy <.pasteshield.json>] [--license <KEY>]',
    '  pasteshield pre-commit  [--license <KEY>]    Scan staged `git diff --cached` & block secret commits',
    '  pasteshield init-policy [--install-hook]     Create starter `.pasteshield.json` (+ Git pre-commit hook)',
    '                            and recommend the VS Code extension in .vscode/extensions.json',
    '  pasteshield pack        <files...> --license <KEY> [--vault <vault.json>]',
    '  pasteshield hook install   --claude|--cursor|--copilot|--gemini|--codex|--opencode [--project] [--restore-shell]',
    '  pasteshield hook uninstall --claude|--cursor|--copilot|--gemini|--codex|--opencode [--project]',
    '                            Protect AI coding agents: mask secrets in what Claude Code reads and',
    '                            restore them in what it writes; stop prompts with secrets (Claude Code, Cursor)',
    '',
    'STDIN / PIPE EXAMPLES:',
    '  cat .env | node bin/pasteshield-cli.js sanitize --vault .pasteshield-vault.json',
    '  pbpaste  | node bin/pasteshield-cli.js sanitize --vault .pasteshield-vault.json | pbcopy',
    '  pbpaste  | node bin/pasteshield-cli.js restore  --vault .pasteshield-vault.json | pbcopy',
    '',
    'OPTIONS:',
    '  --vault <path>       Save/load local bidirectional placeholder map (0600 permissions)',
    '  --no-emails          Keep email addresses unredacted',
    '  --no-ips             Keep RFC1918 / Tailscale private IPv4s unredacted',
    '  --no-entropy         Keep random-looking keys with no known prefix unredacted',
    '  --no-personal-data   Keep card numbers, IBANs and US Social Security numbers unredacted',
    '  --phones             Also redact phone numbers (+CC international and US (NNN) NNN-NNNN)',
    '  --domain <suffix>    [Pro] Redact internal company domains (e.g. corp.acme.internal)',
    '  --pattern <RULE>     [Pro] Custom regex rule formatted as NAME::regex',
    '  --license <KEY>      [Pro] Gumroad License Key for PasteShield Pro or All-Access (or $PASTESHIELD_LICENSE)',
    '  --git-diff           Scan uncommitted `git diff` additions for accidental secret leaks',
    '  --no-editor-recommendation  init-policy / hook install --project: leave .vscode/extensions.json alone',
    '  --json               Emit structured JSON summary (sanitize / scan)',
    '  -q, --quiet          Suppress stderr status summary',
    '  -v, --version        Print version',
    '  -h, --help           Show this help message',
    '',
    'LINKS:',
    '  VS Code extension (Marketplace):           ' + MARKETPLACE_URL,
    '  Cursor / Windsurf / VSCodium (Open VSX):   ' + OPEN_VSX_URL,
    '  Install from a terminal:                   code --install-extension ' + EXTENSION_ID,
    '  Live Browser Playground:                   ' + PLAYGROUND_URL,
    '  Unlock PasteShield Pro ($9):               ' + PRO_URL
  ].join('\n');
  process.stdout.write(help + '\n');
}

function parseArgs(argv) {
  var opts = {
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
    licenseKey: process.env.PASTESHIELD_LICENSE || '',
    gitDiff: false,
    json: false,
    quiet: false,
    help: false,
    version: false
  };

  for (var i = 0; i < argv.length; i++) {
    var arg = argv[i];
    if (arg === '--mcp' || arg === 'mcp') {
      opts.command = 'mcp';
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '-v' || arg === '--version') {
      opts.version = true;
    } else if (arg === '-q' || arg === '--quiet') {
      opts.quiet = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--no-emails') {
      opts.redactEmails = false;
    } else if (arg === '--no-ips') {
      opts.redactInternalIps = false;
    } else if (arg === '--no-entropy') {
      opts.entropyDetection = false;
    } else if (arg === '--no-personal-data') {
      opts.redactPersonalData = false;
    } else if (arg === '--phones') {
      opts.redactPhones = true;
    } else if (arg === '--git-diff') {
      opts.gitDiff = true;
    } else if (arg === '--vault' && i + 1 < argv.length) {
      opts.vaultPath = argv[++i];
    } else if (arg === '--domain' && i + 1 < argv.length) {
      opts.companyDomains.push(argv[++i]);
    } else if (arg === '--pattern' && i + 1 < argv.length) {
      opts.customPatterns.push(argv[++i]);
    } else if (arg === '--policy' && i + 1 < argv.length) {
      opts.policyPath = argv[++i];
    } else if (arg === '--no-editor-recommendation') {
      opts.editorRecommendation = false;
    } else if (arg === '--install-hook') {
      opts.installHook = true;
    } else if (arg === '--license' && i + 1 < argv.length) {
      opts.licenseKey = argv[++i];
    } else if (!opts.command && arg.charAt(0) !== '-') {
      opts.command = arg;
    } else {
      opts.positionals.push(arg);
    }
  }
  return opts;
}

function readStdinSync() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch (_e) {
    return '';
  }
}

/** The file or stdin a command works on, as text, and `write`, which prints text in the input's own encoding (#220). */
function readInput(file) {
  var bytes;
  try {
    bytes = Buffer.from(fs.readFileSync(file || 0));
  } catch (e) {
    if (file) throw e;
    bytes = Buffer.alloc(0);
  }
  var decoded = PasteShieldCore.decodeText(bytes);
  if (!decoded) throw new Error((file || 'the input') + ' is not text PasteShield can read, so nothing was written.');
  return {
    text: decoded.text,
    write: function (text) {
      if (decoded.encoding === 'utf-8') {
        process.stdout.write((decoded.mark ? '\ufeff' : '') + text);
        return;
      }
      var out = Buffer.from((decoded.mark ? '\ufeff' : '') + text, 'utf16le');
      process.stdout.write(decoded.encoding === 'utf-16be' ? out.swap16() : out);
    }
  };
}

function loadVaultFromFile(vault, vaultPath) {
  if (!vaultPath || !fs.existsSync(vaultPath)) {
    return;
  }
  var raw = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
  if (raw && typeof raw === 'object') {
    if (raw.secretToToken) Object.assign(vault.secretToToken, raw.secretToToken);
    if (raw.tokenToSecret) Object.assign(vault.tokenToSecret, raw.tokenToSecret);
    if (raw.tokenMeta) Object.assign(vault.tokenMeta, raw.tokenMeta);
    if (raw.categoryCounters) Object.assign(vault.categoryCounters, raw.categoryCounters);
  }
}

function saveVaultToFile(vault, vaultPath) {
  if (!vaultPath) return;
  var payload = {
    version: PasteShieldCore.VERSION,
    updatedAt: new Date().toISOString(),
    warning: 'LOCAL SECRET VAULT — DO NOT COMMIT TO GIT',
    secretToToken: vault.secretToToken,
    tokenToSecret: vault.tokenToSecret,
    tokenMeta: vault.tokenMeta,
    categoryCounters: vault.categoryCounters
  };
  fs.writeFileSync(vaultPath, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
}

// Limits of a folder scan; a file named on the command line is read whatever its size (#190)
var SCAN_FILE_BYTES = 5 * 1024 * 1024;
var SCAN_MAX_FILES = 2000;

// Node's default of 1 MB made the pre-commit guard pass a larger staged diff unread
var DIFF_MAX_BYTES = 256 * 1024 * 1024;

function startsAsText(file, notRead) {
  var fd = fs.openSync(file, 'r');
  try {
    var head = Buffer.alloc(8192);
    return PasteShieldCore.readText(head.subarray(0, fs.readSync(fd, head, 0, head.length, 0)), file, notRead) !== null;
  } finally {
    fs.closeSync(fd);
  }
}

/** Adds the files under targetPath to walk.files, and what it leaves out to walk.notRead. */
function collectFilesRecursive(targetPath, walk, inFolder) {
  if (walk.full) return;
  var stat;
  var entries;
  var tooBig;
  try {
    stat = fs.statSync(targetPath);
    tooBig = inFolder && stat.isFile() && stat.size > SCAN_FILE_BYTES;
    if (tooBig && !startsAsText(targetPath, walk.notRead)) return;
    if (stat.isDirectory()) {
      if (inFolder && SKIP_DIRS[path.basename(targetPath)]) return;
      var real = fs.realpathSync(targetPath);
      if (walk.seen[real]) return;
      walk.seen[real] = true;
      entries = fs.readdirSync(targetPath);
    }
  } catch (_e) {
    walk.notRead.push(targetPath + ': cannot be read');
    return;
  }
  if (entries) {
    entries.forEach(function (entry) { collectFilesRecursive(path.join(targetPath, entry), walk, true); });
  } else if (stat.isFile()) {
    if (walk.files.length >= walk.maxFiles) {
      walk.full = true;
      walk.notRead.push('everything after the first ' + walk.maxFiles + ' files');
    } else if (tooBig) {
      walk.notRead.push(targetPath + ': over 5 MB');
    } else {
      walk.files.push(targetPath);
    }
  }
}

function runDemo() {
  var vault = PasteShieldCore.createVault();
  var sampleInput = [
    '# Production Billing Service (.env)',
    'OPENAI_API_KEY=sk-proj-EXAMPLE000000000000000000000001',
    'GITHUB_DEPLOY_TOKEN=ghp_EXAMPLE00000000000000000000000001',
    'DATABASE_URL="postgresql://billing_app:DemoPass!99@10.24.18.42:5432/prod_ledger"',
    'ONCALL_ALERT_EMAIL=secops@acme-payments.example'
  ].join('\n');

  var san = vault.sanitize(sampleInput);
  var aiReply = [
    '// Refactored TypeScript config generated safely by ChatGPT / Claude:',
    'export const runtimeConfig = {',
    /* node:coverage ignore next 4 */ // the fixed demo input always yields these four placeholders
    '  llmApiKey: "' + (san.placeholdersUsed[1] || '<OPENAI_KEY_1>') + '",',
    '  dbConnection: "' + (san.placeholdersUsed[0] || '<DB_URI_1>') + '",',
    '  deployToken: "' + (san.placeholdersUsed[2] || '<GITHUB_TOKEN_1>') + '",',
    '  alertRecipient: "' + (san.placeholdersUsed[3] || '<EMAIL_1>') + '"',
    '};'
  ].join('\n');

  var restored = vault.restore(aiReply);

  var lines = [
    '======================================================================',
    '  PasteShield v' + PasteShieldCore.VERSION + ' — 100% Offline Reversible Sanitization Demo',
    '======================================================================',
    '',
    '[1] RAW LOCAL SNIPPET (NEVER SENT TO CLOUD LLMs):',
    '----------------------------------------------------------------------',
    sampleInput,
    '',
    '[2] SANITIZED PROMPT SAFE FOR CHATGPT / CLAUDE / CURSOR (' + san.totalRedactions + ' redacted):',
    '----------------------------------------------------------------------',
    san.sanitizedText,
    '',
    '[3] SIMULATED AI CODE REPLY (PRESERVES SEMANTIC PLACEHOLDERS):',
    '----------------------------------------------------------------------',
    aiReply,
    '',
    '[4] 1-CLICK LOCAL RESTORATION (' + restored.restoredCount + ' credentials restored in <1ms):',
    '----------------------------------------------------------------------',
    restored.restoredText,
    '',
    'Install for VS Code (Marketplace):         ' + MARKETPLACE_URL,
    'Cursor / Windsurf / VSCodium (Open VSX):   ' + OPEN_VSX_URL,
    'Or from a terminal:                        code --install-extension ' + EXTENSION_ID,
    'Interactive Browser Playground:            ' + PLAYGROUND_URL
  ];
  process.stdout.write(lines.join('\n') + '\n');
  return 0;
}

/** Recommends the editor extension to teammates in <folder>/.vscode/extensions.json and says what happened (#146). */
function recommendEditor(folder) {
  var line = EditorRecommendation.describe(EditorRecommendation.recommend(folder));
  if (line) process.stdout.write('[PasteShield] ' + line + '\n');
}

/** The checkout's top folder, where git runs the pre-commit hook; null outside a checkout. */
function gitTopLevel(cwd) {
  try {
    return path.resolve(cwd, childProcess.execSync('git rev-parse --show-toplevel', { cwd: cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim());
  } catch (_e) {
    return null;
  }
}

/** ./.pasteshield.json, else the checkout's top-level one, which the pre-commit hook reads (#39). */
function defaultPolicyPath() {
  var cwd = process.cwd();
  var local = path.join(cwd, '.pasteshield.json');
  if (fs.existsSync(local)) return local;
  var top = gitTopLevel(cwd);
  return top ? path.join(top, '.pasteshield.json') : local;
}

function applyRepoPolicy(opts) {
  var candidate = opts.policyPath || defaultPolicyPath();
  if (!fs.existsSync(candidate)) {
    if (opts.policyPath) opts.policyProblems = [opts.policyPath + ': not found'];
    return null;
  }
  var parsed = PasteShieldCore.parsePolicyConfig(fs.readFileSync(candidate, 'utf8'));
  opts.policyProblems = parsed.problems.map(function (problem) {
    return (opts.policyPath || path.basename(candidate)) + ': ' + problem;
  });
  if (!parsed.valid) return null;
  if (typeof parsed.redactEmails === 'boolean' && opts.redactEmails !== false) {
    opts.redactEmails = parsed.redactEmails;
  }
  if (typeof parsed.redactInternalIps === 'boolean' && opts.redactInternalIps !== false) {
    opts.redactInternalIps = parsed.redactInternalIps;
  }
  if (parsed.entropy === false) {
    opts.entropyDetection = false;
  }
  if (parsed.redactPersonalData === false) {
    opts.redactPersonalData = false;
  }
  if (parsed.redactPhones === true) {
    opts.redactPhones = true;
  }
  for (var i = 0; i < parsed.companyDomains.length; i++) {
    if (opts.companyDomains.indexOf(parsed.companyDomains[i]) === -1) {
      opts.companyDomains.push(parsed.companyDomains[i]);
    }
  }
  for (var j = 0; j < parsed.customPatterns.length; j++) {
    opts.customPatterns.push(parsed.customPatterns[j]);
  }
  return parsed;
}

// What `init-policy` writes as an example. Nobody asked for these rules, so a scan without Pro does not report them (#215).
var STARTER_DOMAIN = 'internal.company.example';
var STARTER_RULE = { "name": "INTERNAL_TICKET_TOKEN", "pattern": "SEC-[A-Z0-9]{12,}", "flags": "g" };

function rulesNeedingPro(opts, isPro) {
  return PasteShieldCore.rulesNeedingPro({
    companyDomains: opts.companyDomains.filter(function (domain) { return domain !== STARTER_DOMAIN; }),
    customPatterns: opts.customPatterns.filter(function (rule) { return rule.pattern !== STARTER_RULE.pattern; })
  }, isPro);
}

function runInitPolicy(opts) {
  var target = opts.policyPath || defaultPolicyPath();
  if (!fs.existsSync(target)) {
    var policyObj = {
      "$comment": "PasteShield Team Redaction & Pre-Commit Policy — safe to commit to Git",
      "teamName": "Engineering",
      "redactEmails": true,
      "redactInternalIps": true,
      "blockPreCommitOnSecret": true,
      "companyDomains": [STARTER_DOMAIN],
      "customPatterns": [STARTER_RULE]
    };
    fs.writeFileSync(target, JSON.stringify(policyObj, null, 2) + '\n', 'utf8');
    process.stdout.write('[PasteShield] Created team policy: ' + target + '\n');
  } else {
    process.stdout.write('[PasteShield] Policy already exists: ' + target + '\n');
  }
  if (opts.editorRecommendation !== false) {
    var policyDir = path.dirname(path.resolve(target));
    recommendEditor(gitTopLevel(policyDir) || policyDir);
  }

  if (opts.installHook) {
    var hookFile = gitPreCommitHookPath();
    if (!hookFile) {
      process.stderr.write('[PasteShield] Not inside a Git checkout: no pre-commit hook installed. Run this again inside your repository.\n');
      return 1;
    }
    var existing = fs.existsSync(hookFile) ? fs.readFileSync(hookFile, 'utf8') : '';
    if (existing && existing.indexOf(HOOK_MARKER) === -1) {
      process.stderr.write('[PasteShield] Kept your existing Git pre-commit hook: ' + hookFile + '\n' +
        '[PasteShield] Add this line to it to run the secret gate: ' + pinnedCliCommand() + ' pre-commit\n');
      return 1;
    }
    fs.mkdirSync(path.dirname(hookFile), { recursive: true });
    fs.writeFileSync(hookFile, preCommitHookScript(), { mode: 0o755 });
    process.stdout.write('[PasteShield] Installed Git pre-commit secret gate: ' + hookFile + '\n');
  }
  return 0;
}

/** The pre-commit file git runs: honours core.hooksPath, subdirectories and linked worktrees (#34). */
function gitPreCommitHookPath() {
  var cwd = process.cwd();
  var hooksDir;
  try {
    hooksDir = path.resolve(cwd, childProcess.execSync('git rev-parse --git-path hooks', { cwd: cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim());
  } catch (_e) {
    return null;
  }
  // husky v9 points core.hooksPath at its generated .husky/_, whose hooks run the user's .husky/<hook>
  if (path.basename(hooksDir) === '_' && path.basename(path.dirname(hooksDir)) === '.husky') {
    hooksDir = path.dirname(hooksDir);
  }
  return path.join(hooksDir, 'pre-commit');
}

/** This release, pinned, so a later push to main cannot change what the hook runs (#15). */
function pinnedCliCommand() {
  return 'npx --yes pasteshield@' + PasteShieldCore.VERSION;
}

function preCommitHookScript() {
  return '#!/bin/sh\n' + HOOK_MARKER + '\n' +
    'if command -v pasteshield >/dev/null 2>&1; then\n' +
    '  exec pasteshield pre-commit\n' +
    'fi\n' +
    'exec ' + pinnedCliCommand() + ' pre-commit\n';
}

function runGit(command) {
  return childProcess.execSync(command, { maxBuffer: DIFF_MAX_BYTES, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** The gate: a commit it could not check, in whole or in part, does not go through (#219). */
async function runPreCommit(opts) {
  var staged;
  try {
    staged = await GitDiff.readGitDiff(runGit, '--cached', 'git-diff-staged');
  } catch (e) {
    process.stderr.write('[PasteShield] Commit stopped: ' + (e.code === 'ENOBUFS'
      ? 'the staged diff is over 256 MB and was not scanned. Commit it in smaller parts.'
      : 'the staged diff could not be read (' + String(e.stderr || e.message).trim().split('\n')[0] + ').') + '\n');
    return 1;
  }
  if (staged.empty) return 0;
  opts.gitDiff = true;
  opts._staged = staged;
  var rc = await runScan(opts);
  if (rc !== 2 && staged.notRead.length) {
    process.stderr.write('[PasteShield] Commit stopped: part of it could not be checked. Check it yourself, then use `git commit --no-verify`.\n');
    return 1;
  }
  return rc !== 0 ? 1 : 0;
}

async function prepareVault(opts) {
  var vault = PasteShieldCore.createVault();
  if (opts && opts.licenseKey && String(opts.licenseKey).trim()) {
    var check = await vault.verifyGumroadLicense(opts.licenseKey);
    if (!check.valid && !opts.quiet) {
      process.stderr.write('[PasteShield Pro] Gumroad license verification failed (' + check.reason + '). Continuing in Free tier.\n');
    }
  }
  return vault;
}

/** On stderr even with --quiet: text the user believes is masked is about to leave. */
function warnRulesNotApplied(opts, vault) {
  var broken = PasteShieldCore.rulesNotApplied(opts, vault.isPro());
  if (!broken.length) return;
  process.stderr.write('[PasteShield] Rules not applied: ' + PasteShieldCore.describeNotRead(broken) + '. What they should mask is not masked.\n');
}

async function runSanitize(opts) {
  var input = readInput(opts.positionals[0]);

  var vault = await prepareVault(opts);
  loadVaultFromFile(vault, opts.vaultPath);

  var res = vault.sanitize(input.text.replace(/\0/g, ' '), {
    redactEmails: opts.redactEmails,
    redactInternalIps: opts.redactInternalIps,
    entropyDetection: opts.entropyDetection,
    redactPersonalData: opts.redactPersonalData,
    redactPhones: opts.redactPhones,
    companyDomains: opts.companyDomains,
    customPatterns: opts.customPatterns
  });

  if (opts.vaultPath) {
    saveVaultToFile(vault, opts.vaultPath);
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  } else {
    input.write(res.sanitizedText);
  }
  warnRulesNotApplied(opts, vault);

  if (!opts.quiet) {
    process.stderr.write(
      '[PasteShield] Redacted ' + res.totalRedactions + ' secret(s) across ' +
      Object.keys(res.countsByCategory).length + ' detector(s)' +
      (opts.vaultPath ? ' -> vault saved to ' + opts.vaultPath : '') + '\n'
    );
    if (res.proGatedCustomRules > 0) {
      process.stderr.write(
        '[PasteShield Pro] ' + res.proGatedCustomRules +
        ' custom domain/regex rule(s) skipped (pass --license <GUMROAD_KEY> or $PASTESHIELD_LICENSE: ' + PRO_URL + ')\n'
      );
    }
  }
  return 0;
}

function runRestore(opts) {
  if (!opts.vaultPath) {
    process.stderr.write('[PasteShield] Error: `restore` requires `--vault <vault.json>` created during `sanitize`.\n');
    return 1;
  }
  if (!fs.existsSync(opts.vaultPath)) {
    process.stderr.write('[PasteShield] Error: Vault file not found: ' + opts.vaultPath + '\n');
    return 1;
  }
  var input = readInput(opts.positionals[0]);

  var vault = PasteShieldCore.createVault();
  loadVaultFromFile(vault, opts.vaultPath);

  var res = vault.restore(input.text);
  input.write(res.restoredText);

  if (!opts.quiet) {
    process.stderr.write(
      '[PasteShield] Restored ' + res.restoredCount + ' placeholder(s)' +
      (res.unresolvedPlaceholders.length
        ? ' (' + res.unresolvedPlaceholders.length + ' unresolved: ' + res.unresolvedPlaceholders.join(', ') + ')'
        : '') + '\n'
    );
  }
  return 0;
}

async function runScan(opts) {
  var targets = [];
  var walk = { files: [], notRead: [], seen: {}, maxFiles: SCAN_MAX_FILES };
  if (opts.gitDiff) {
    var diff = opts._staged || await GitDiff.readGitDiff(runGit, 'HEAD', 'git-diff-HEAD');
    targets = diff.targets;
    walk.notRead = diff.notRead;
  } else {
    var roots = opts.positionals.length > 0 ? opts.positionals : ['.'];
    for (var r = 0; r < roots.length; r++) {
      collectFilesRecursive(roots[r], walk, false);
    }
    for (var f = 0; f < walk.files.length; f++) {
      var fp = walk.files[f];
      if (path.basename(fp).indexOf('.pasteshield-vault') === 0) continue;
      try {
        var content = PasteShieldCore.readText(fs.readFileSync(fp), fp, walk.notRead);
        if (content !== null) targets.push({ path: fp, content: content });
      } catch (_e) {
        walk.notRead.push(fp + ': cannot be read');
      }
    }
  }
  var notRead = walk.notRead;

  var vault = await prepareVault(opts);
  var broken = PasteShieldCore.rulesNotApplied(opts, vault.isPro());
  var gated = rulesNeedingPro(opts, vault.isPro());
  broken = broken.concat(gated);
  // 1 when nothing could be read or a rule did not run: a CI step must not pass on a typo or a missing key
  var cleanExit = broken.length || (notRead.length && !targets.length) ? 1 : 0;
  if (vault.isPro()) {
    var proReport = vault.buildSecretAuditReport(targets, {
      redactEmails: opts.redactEmails,
      redactInternalIps: opts.redactInternalIps,
      entropyDetection: opts.entropyDetection,
      redactPersonalData: opts.redactPersonalData,
      redactPhones: opts.redactPhones,
      companyDomains: opts.companyDomains,
      customPatterns: opts.customPatterns,
      policyProblems: opts.policyProblems,
      notRead: notRead
    });
    if (opts.json) {
      process.stdout.write(JSON.stringify(proReport, null, 2) + '\n');
    } else {
      process.stdout.write(proReport.markdown);
    }
    return proReport.findingsCount > 0 ? 2 : cleanExit;
  }

  // Free community scanner: fast masked terminal summary using built-in detectors
  var findings = [];
  var scanVault = PasteShieldCore.createVault();
  for (var i = 0; i < targets.length; i++) {
    var item = targets[i];
    var lines = item.content.split(/\r?\n/);
    var keyBlocks = scanVault.findKeyBlocks(lines);
    for (var lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      var rawLine = lines[lineIdx];
      var lineRes = scanVault.scanLine(rawLine, lineIdx, keyBlocks, {
        redactEmails: opts.redactEmails,
        redactInternalIps: opts.redactInternalIps,
        entropyDetection: opts.entropyDetection,
        redactPersonalData: opts.redactPersonalData,
        redactPhones: opts.redactPhones
      });
      if (lineRes && lineRes.totalRedactions > 0) {
        for (var p = 0; p < lineRes.placeholdersUsed.length; p++) {
          var ph = lineRes.placeholdersUsed[p];
          /* node:coverage ignore next 2 */ // scanVault is fresh, so every placeholder has a value and metadata
          var rawVal = scanVault.tokenToSecret[ph] || '';
          var meta = scanVault.tokenMeta[ph] || {};
          findings.push({
            path: item.path,
            line: item.lineNumbers ? item.lineNumbers[lineIdx] : lineIdx + 1,
            /* node:coverage ignore next 2 */ // intern() always records a category and a severity
            category: meta.category || 'SECRET',
            severity: meta.severity || 'HIGH',
            placeholder: ph,
            maskedPreview: PasteShieldCore.maskSecretPreview(rawVal)
          });
        }
      }
    }
  }

  if (opts.json) {
    process.stdout.write(JSON.stringify({
      scannedCount: targets.length,
      findingsCount: findings.length,
      findings: findings,
      notRead: notRead,
      rulesNotApplied: broken
    }, null, 2) + '\n');
    return findings.length > 0 ? 2 : cleanExit;
  }

  process.stdout.write('PasteShield Local Secret Scan — ' + targets.length + ' target(s) inspected\n');
  if (notRead.length) process.stdout.write('Not read: ' + PasteShieldCore.describeNotRead(notRead) + '\n');
  if (broken.length) process.stdout.write('Rules not applied: ' + PasteShieldCore.describeNotRead(broken) + '\n');
  if (gated.length) process.stdout.write('Pass --license <GUMROAD_KEY> or set $PASTESHIELD_LICENSE to apply them: ' + PRO_URL + '\n');
  if (findings.length === 0) {
    process.stdout.write(notRead.length || broken.length
      ? 'Status: INCOMPLETE (0 hardcoded secrets detected in what was read)\n'
      : 'Status: CLEAN (0 hardcoded secrets detected)\n');
    return cleanExit;
  }

  process.stdout.write('Status: FOUND ' + findings.length + ' potential secret exposure(s):\n');
  for (var k = 0; k < findings.length; k++) {
    var fd = findings[k];
    process.stdout.write(
      '  [' + fd.severity + '] ' + fd.path + ':' + fd.line +
      '  ' + fd.category + ' -> ' + fd.placeholder + ' (' + fd.maskedPreview + ')\n'
    );
  }
  process.stdout.write(
    '\nTip: Unlock full Markdown Audit Reports + Custom Company Domain/Regex rules with PasteShield Pro ($9): ' + PRO_URL + '\n'
  );
  return 2;
}

async function runPack(opts) {
  if (opts.positionals.length === 0) {
    process.stderr.write('[PasteShield] Error: `pack` requires one or more file paths.\n');
    return 1;
  }
  var vault = await prepareVault(opts);
  if (!vault.isPro()) {
    process.stderr.write(
      '[PasteShield Pro] Multi-File Sanitized AI Markdown Context Pack requires a valid Gumroad PasteShield Pro or CraftLeaf All-Access license key (`--license <KEY>` or `$PASTESHIELD_LICENSE`).\n' +
      'Get lifetime license ($9 one-time): ' + PRO_URL + '\n'
    );
    return 1;
  }
  loadVaultFromFile(vault, opts.vaultPath);

  var files = opts.positionals.map(function (fp) {
    return {
      path: fp,
      content: readInput(fp).text.replace(/\0/g, ' ')
    };
  });

  var res = vault.buildContextPack(files, {
    redactEmails: opts.redactEmails,
    redactInternalIps: opts.redactInternalIps,
    entropyDetection: opts.entropyDetection,
    redactPersonalData: opts.redactPersonalData,
    redactPhones: opts.redactPhones,
    companyDomains: opts.companyDomains,
    customPatterns: opts.customPatterns
  });

  if (opts.vaultPath) {
    saveVaultToFile(vault, opts.vaultPath);
  }
  process.stdout.write(res.markdown);
  warnRulesNotApplied(opts, vault);
  return 0;
}

async function main() {
  var opts = parseArgs(process.argv.slice(2));
  if (opts.version) {
    process.stdout.write(PasteShieldCore.VERSION + '\n');
    process.exit(0);
  }
  if (opts.help || !opts.command) {
    printHelp();
    process.exit(0);
  }
  applyRepoPolicy(opts);

  var code = 0;
  if (opts.command === 'mcp') {
    require('./pasteshield-mcp').startMcpServer();
    return;
  } else if (opts.command === 'demo') {
    code = runDemo();
  } else if (opts.command === 'init-policy') {
    code = runInitPolicy(opts);
  } else if (opts.command === 'pre-commit') {
    code = await runPreCommit(opts);
  } else if (opts.command === 'sanitize') {
    code = await runSanitize(opts);
  } else if (opts.command === 'restore') {
    code = runRestore(opts);
  } else if (opts.command === 'scan') {
    code = await runScan(opts);
  } else if (opts.command === 'pack') {
    code = await runPack(opts);
  } else if (opts.command === 'hook') {
    code = require('./pasteshield-hook').runHook(opts);
  } else {
    process.stderr.write('[PasteShield] Unknown command: ' + opts.command + '\n\n');
    printHelp();
    code = 1;
  }
  // stdout to a pipe is asynchronous on macOS: exiting at once would cut the output at the 64 KB pipe buffer (#26).
  process.exitCode = code;
  process.stdout.write('', function () { process.exit(code); });
}

module.exports = {
  parseArgs: parseArgs,
  readStdinSync: readStdinSync,
  loadVaultFromFile: loadVaultFromFile,
  saveVaultToFile: saveVaultToFile,
  collectFilesRecursive: collectFilesRecursive,
  runDemo: runDemo,
  applyRepoPolicy: applyRepoPolicy,
  runInitPolicy: runInitPolicy,
  runPreCommit: runPreCommit,
  prepareVault: prepareVault,
  runSanitize: runSanitize,
  runRestore: runRestore,
  runScan: runScan,
  runPack: runPack,
  pinnedCliCommand: pinnedCliCommand,
  recommendEditor: recommendEditor
};

if (require.main === module) {
  main().catch(function (err) {
    /* node:coverage ignore next */ // every rejection of main() is an Error with a message; String(err) is a guard
    process.stderr.write('[PasteShield] Fatal error: ' + (err && err.message ? err.message : String(err)) + '\n');
    process.exit(1);
  });
}
