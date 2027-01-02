#!/usr/bin/env node
/**
 * PasteShield MCP Server (Model Context Protocol — Zero-Dependency stdio JSON-RPC 2.0)
 * Exposes 100% local, zero-network secret sanitization, restoration, and audit tools
 * for Claude Desktop, Cursor, Windsurf, VS Code Copilot, and Zed.
 *
 * Run with zero install via npx:
 *   npx -y pasteshield --mcp
 */
'use strict';

var fs = require('fs');
var path = require('path');
var PasteShieldCore = require('../sanitizer-core');

var sessionVault = PasteShieldCore.createVault({ firstNumber: PasteShieldCore.randomFirstNumber() });
var lastVerifiedMcpKey = '';

async function ensureMcpLicense(argLicenseKey) {
  var candidate = String(argLicenseKey || process.env.PASTESHIELD_LICENSE || '').trim();
  if (!candidate) return;
  if (candidate === lastVerifiedMcpKey && sessionVault.isPro()) return;
  var res = await sessionVault.verifyGumroadLicense(candidate);
  if (res && res.valid) {
    lastVerifiedMcpKey = candidate;
  }
}

var TOOLS = [
  {
    name: 'sanitize_snippet',
    description: 'Scrub API keys, JWTs, DB URIs, cloud credentials, PEM private keys, and internal IPs into deterministic reversible placeholders (<OPENAI_KEY_1>, <DB_URI_1>) stored strictly in local process RAM.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Raw code, .env snippet, or stack trace to sanitize locally.' },
        redactEmails: { type: 'boolean', description: 'Redact email addresses (default true).' },
        redactInternalIps: { type: 'boolean', description: 'Redact RFC1918/CGNAT internal IPv4 addresses (default true).' },
        entropyDetection: { type: 'boolean', description: 'Redact random-looking keys with no known prefix (default true).' },
        redactPersonalData: { type: 'boolean', description: 'Redact checksum-valid card numbers, IBANs and US Social Security numbers (default true).' },
        redactPhones: { type: 'boolean', description: 'Redact phone numbers: +CC international and US (NNN) NNN-NNNN (default false).' },
        companyDomains: { type: 'array', items: { type: 'string' }, description: '[Pro] Internal company domains to redact.' },
        customPatterns: { type: 'array', items: { type: 'string' }, description: '[Pro] Custom regex rules ("LABEL::pattern" or domain strings).' },
        licenseKey: { type: 'string', description: '[Optional Pro] Gumroad license key (or set $PASTESHIELD_LICENSE).' }
      },
      required: ['text']
    }
  },
  {
    name: 'restore_snippet',
    description: 'Restore <CATEGORY_N> placeholders to their original secret values from the in-memory PasteShield session vault and write the result to a local file inside the workspace root. The restored text is never returned to the model: the result only says how many placeholders were restored and where the file was written.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text or refactored code containing <CATEGORY_N> placeholders.' },
        outputPath: { type: 'string', description: 'File to write the restored text to, relative to the workspace root (the server\'s working directory or $PASTESHIELD_WORKSPACE_ROOT). Paths outside the root are refused; an existing file is overwritten.' }
      },
      required: ['text', 'outputPath']
    }
  },
  {
    name: 'audit_workspace_secrets',
    description: 'List where credentials sit in a file or directory inside the workspace root (the server\'s folder or $PASTESHIELD_WORKSPACE_ROOT), including gitignored and never-committed files such as .env that commit and push scanners never see, and return ONLY masked previews (never raw secret values), so the agent knows which files hold secrets without reading them. companyDomains and customPatterns apply with a PasteShield Pro license key.',
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: { type: 'string', description: 'File or directory inside the workspace root to audit, relative to the root or absolute (defaults to the whole workspace). Paths and symlinks leading outside are refused or skipped.' },
        companyDomains: { type: 'array', items: { type: 'string' }, description: '[Pro] Internal company domains to detect during workspace audit.' },
        customPatterns: { type: 'array', items: { type: 'string' }, description: '[Pro] Custom regex rules ("LABEL::pattern" or domain strings) to detect.' },
        licenseKey: { type: 'string', description: '[Optional Pro] Gumroad license key (or set $PASTESHIELD_LICENSE).' }
      }
    }
  }
];

var SKIP_DIRS = { '.git': true, 'node_modules': true, 'dist': true, 'build': true, '.next': true, 'vendor': true };

// Limits of a folder audit; a file named as targetPath is read whatever its size (#190)
var AUDIT_FILE_BYTES = 2 * 1024 * 1024;
var AUDIT_MAX_FILES = 1000;

/**
 * Walks the audit target without leaving the workspace: symlinks are followed only when their real
 * path stays under realRoot, each real directory is read once (no symlink loops), and anything that
 * cannot be read or points outside is counted in acc.skipped instead of failing the audit (#22).
 */
function collectFiles(target, realRoot, acc, inFolder) {
  if (acc.full) return;
  var real;
  var st;
  try {
    real = fs.realpathSync(target);
    if (real !== realRoot && !isInside(realRoot, real)) {
      acc.skipped++;
      return;
    }
    st = fs.statSync(real);
  } catch (_e) {
    acc.skipped++;
    return;
  }
  if (st.isFile()) {
    if (acc.files.length >= AUDIT_MAX_FILES) {
      acc.full = true;
      acc.notRead.push('everything after the first ' + AUDIT_MAX_FILES + ' files');
    } else if (inFolder && st.size > AUDIT_FILE_BYTES) {
      acc.notRead.push(path.relative(acc.top, target) + ': over 2 MB');
    } else {
      acc.files.push(target);
    }
    return;
  }
  if (!st.isDirectory() || acc.seen[real]) return;
  acc.seen[real] = true;
  var entries;
  try {
    entries = fs.readdirSync(real);
  } catch (_e) {
    acc.skipped++;
    return;
  }
  for (var i = 0; i < entries.length; i++) {
    if (SKIP_DIRS[entries[i]]) continue;
    collectFiles(path.join(target, entries[i]), realRoot, acc, true);
  }
}

function pathExists(p) {
  try {
    fs.lstatSync(p); // lstat, so a dangling symlink counts as existing and realpath then refuses it
    return true;
  } catch (_e) {
    return false;
  }
}

function isInside(root, candidate) {
  var rel = path.relative(root, candidate);
  return rel !== '' && rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel);
}

/** PasteShield's own folder: a plugin host (Agent Plugins, Gemini CLI, Cursor) may start the server here. */
var PACKAGE_ROOT = path.resolve(__dirname, '..');
var settings = { rootsTimeoutMs: 5000 };
var client = { roots: false, rootDirs: null };
var pendingRequests = {};
var nextRequestId = 1;

function realOrSelf(dir) {
  try { return fs.realpathSync(dir); } catch (_e) { return dir; }
}

/** Asks the client for its workspace folders (MCP roots/list); null when it does not answer in time. */
function requestClientRoots() {
  var id = 'pasteshield-roots-' + nextRequestId++;
  return new Promise(function (resolve) {
    var timer = setTimeout(function () { delete pendingRequests[id]; resolve(null); }, settings.rootsTimeoutMs);
    pendingRequests[id] = function (msg) {
      clearTimeout(timer);
      var roots = (msg.result && Array.isArray(msg.result.roots)) ? msg.result.roots : [];
      var dirs = roots.map(function (r) { return r && typeof r.uri === 'string' && /^file:\/\//i.test(r.uri) ? r.uri : ''; })
        .filter(Boolean).map(function (uri) { return require('url').fileURLToPath(uri); });
      resolve(dirs);
    };
    sendMessage({ jsonrpc: '2.0', id: id, method: 'roots/list' });
  });
}

/** Answers a request this server sent; true when msg was such an answer. */
function settleResponse(msg) {
  if (!msg || typeof msg !== 'object' || msg.method !== undefined || !pendingRequests[msg.id]) return false;
  var settle = pendingRequests[msg.id];
  delete pendingRequests[msg.id];
  settle(msg);
  return true;
}

/**
 * The workspace root every file tool is confined to: $PASTESHIELD_WORKSPACE_ROOT, else the server's
 * folder unless that is the filesystem root or PasteShield's own folder (a plugin host's default), else
 * the Copilot CLI session's folder ($COPILOT_SESSION_CWD: Copilot starts plugin servers in the plugin's
 * folder and asks for no roots, #87), else the client's first workspace folder (MCP roots). A host
 * variable left unexpanded counts as unset.
 */
async function workspaceRoot(tool) {
  var fromEnv = String(process.env.PASTESHIELD_WORKSPACE_ROOT || '');
  if (fromEnv.indexOf('${') !== -1) fromEnv = '';
  var root = path.resolve(fromEnv || process.cwd());
  var usable = path.dirname(root) !== root && (fromEnv || realOrSelf(root) !== realOrSelf(PACKAGE_ROOT));
  var hostDir = String(process.env.COPILOT_SESSION_CWD || '');
  if (!usable && !fromEnv && path.isAbsolute(hostDir) && path.dirname(path.resolve(hostDir)) !== path.resolve(hostDir) &&
      realOrSelf(hostDir) !== realOrSelf(PACKAGE_ROOT)) {
    return path.resolve(hostDir);
  }
  if (!usable && !fromEnv && client.roots) {
    if (!client.rootDirs) client.rootDirs = await requestClientRoots();
    var first = client.rootDirs && client.rootDirs.length ? path.resolve(client.rootDirs[0]) : '';
    if (first && path.dirname(first) !== first) return first;
  }
  if (!usable) {
    throw new Error(tool + ' needs a workspace root: start the server in your project folder or set PASTESHIELD_WORKSPACE_ROOT.');
  }
  return root;
}

/**
 * Resolves raw against the workspace root and refuses anything outside it, also after following
 * symlinks of the longest existing prefix. allowRoot accepts the root itself (an audit of the whole
 * workspace). Returns the real path and the real root.
 */
function confineToRoot(root, raw, outside, allowRoot) {
  var file = path.resolve(root, raw);
  if (!(allowRoot && file === root) && !isInside(root, file)) throw outside;
  var realRoot = fs.realpathSync(root);
  var existing = file;
  while (!pathExists(existing)) existing = path.dirname(existing);
  var realFile = path.join(fs.realpathSync(existing), path.relative(existing, file));
  if (!(allowRoot && realFile === realRoot) && !isInside(realRoot, realFile)) throw outside;
  return { file: realFile, realRoot: realRoot };
}

/**
 * restore_snippet writes the restored text to a file instead of answering with it: an MCP tool
 * result goes straight into the model context, which is exactly where the secrets must not go (#6).
 * The file must stay inside the workspace root, also after following symlinks.
 */
async function resolveRestoreTarget(outputPath) {
  var root = await workspaceRoot('restore_snippet');
  var raw = String(outputPath || '').trim();
  if (!raw) {
    throw new Error('restore_snippet needs outputPath, a file inside ' + root + ' that receives the restored text (secrets are never returned to the model).');
  }
  var t = confineToRoot(root, raw, new Error('restore_snippet refuses to write outside the workspace root ' + root + ': ' + raw), false);
  fs.mkdirSync(path.dirname(t.file), { recursive: true });
  return { file: t.file, relative: path.relative(t.realRoot, t.file) };
}

/**
 * audit_workspace_secrets only reads inside the workspace root: a prompt-injected "audit ~/.ssh" must
 * not list where the user keeps credentials (#22).
 */
async function resolveAuditTarget(targetPath) {
  var root = await workspaceRoot('audit_workspace_secrets');
  var raw = String(targetPath || '').trim() || '.';
  return confineToRoot(root, raw, new Error('audit_workspace_secrets refuses to read outside the workspace root ' + root + ': ' + raw), true);
}

async function handleToolCall(params) {
  var name = params && params.name;
  var args = (params && params.arguments) || {};
  await ensureMcpLicense(args.licenseKey);

  var rules = {
    companyDomains: Array.isArray(args.companyDomains) ? args.companyDomains : [],
    customPatterns: Array.isArray(args.customPatterns) ? args.customPatterns : []
  };
  var broken = PasteShieldCore.rulesNotApplied(rules, sessionVault.isPro()).concat(PasteShieldCore.rulesNeedingPro(rules, sessionVault.isPro()));
  var brokenNote = broken.length ? { rulesNotApplied: broken } : {};

  if (name === 'sanitize_snippet') {
    var res = sessionVault.sanitize(String(args.text || ''), {
      redactEmails: args.redactEmails !== false,
      redactInternalIps: args.redactInternalIps !== false,
      entropyDetection: args.entropyDetection !== false,
      redactPersonalData: args.redactPersonalData !== false,
      redactPhones: args.redactPhones === true,
      companyDomains: Array.isArray(args.companyDomains) ? args.companyDomains : [],
      customPatterns: Array.isArray(args.customPatterns) ? args.customPatterns : []
    });
    var payload = {
      sanitizedText: res.sanitizedText,
      redactionCount: res.totalRedactions,
      proActive: res.proActive,
      activeVaultPlaceholders: sessionVault.size(),
      categoriesDetected: res.countsByCategory
    };
    return { content: [{ type: 'text', text: JSON.stringify(Object.assign(payload, brokenNote), null, 2) }] };
  }

  if (name === 'restore_snippet') {
    var target = await resolveRestoreTarget(args.outputPath);
    var r = sessionVault.restore(String(args.text || ''));
    fs.writeFileSync(target.file, r.restoredText, 'utf8');
    var out = {
      writtenTo: target.relative,
      restoredCount: r.restoredCount,
      /* node:coverage ignore next */ // restore() always returns an array here
      unresolvedPlaceholders: r.unresolvedPlaceholders || [],
      note: 'The restored text was written locally and is not included in this result, so the secrets stay out of the model context.'
    };
    return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
  }

  if (name === 'audit_workspace_secrets') {
    var auditTarget = await resolveAuditTarget(args.targetPath);
    var rootTarget = auditTarget.file;
    var walk = { top: rootTarget, files: [], skipped: 0, notRead: [], seen: {} };
    if (pathExists(rootTarget)) collectFiles(rootTarget, auditTarget.realRoot, walk, false);
    var files = walk.files;
    var auditVault = PasteShieldCore.createVault();
    if (sessionVault.isPro() && lastVerifiedMcpKey) {
      await auditVault.verifyGumroadLicense(lastVerifiedMcpKey);
    }
    var scanOpts = {
      redactEmails: false,
      redactInternalIps: false,
      redactPersonalData: false,
      companyDomains: Array.isArray(args.companyDomains) ? args.companyDomains : [],
      customPatterns: Array.isArray(args.customPatterns) ? args.customPatterns : []
    };
    var findings = [];
    for (var i = 0; i < files.length; i++) {
      var content = '';
      try { content = PasteShieldCore.readText(fs.readFileSync(files[i]), path.relative(walk.top, files[i]) || path.basename(files[i]), walk.notRead); } catch (_e) { walk.skipped++; continue; }
      if (content === null) continue;
      auditVault.clear();
      var scan = auditVault.sanitize(content, scanOpts);
      if (scan.totalRedactions > 0) {
        var ents = auditVault.entries();
        for (var j = 0; j < ents.length; j++) {
          findings.push({
            file: path.relative(rootTarget, files[i]) || path.basename(files[i]),
            category: ents[j].category,
            severity: ents[j].severity,
            /* node:coverage ignore next */ // entries() always sets a non-empty preview
            maskedPreview: ents[j].preview || ents[j].maskedPreview,
            placeholder: ents[j].placeholder
          });
        }
      }
    }
    return {
      content: [{
        type: 'text',
        text: JSON.stringify(Object.assign({
          scannedFiles: files.length,
          skipped: walk.skipped,
          notRead: walk.notRead.length > 50 ? walk.notRead.slice(0, 50).concat('+' + (walk.notRead.length - 50) + ' more') : walk.notRead,
          findingsCount: findings.length,
          proActive: auditVault.isPro(),
          findings: findings.slice(0, 100)
        }, brokenNote), null, 2)
      }]
    };
  }

  throw new Error('Unknown tool: ' + name);
}

var useContentLengthFraming = false;

function sendMessage(msg) {
  var json = JSON.stringify(msg);
  if (useContentLengthFraming) {
    var byteLen = Buffer.byteLength(json, 'utf8');
    process.stdout.write('Content-Length: ' + byteLen + '\r\n\r\n' + json);
  } else {
    process.stdout.write(json + '\n');
  }
}

async function dispatchRpc(req) {
  if (!req || typeof req !== 'object') return;
  var id = req.id;
  var method = req.method;

  // Notifications have no id and require no response; neither does a late answer to our roots/list
  if (id === undefined || id === null || method === undefined) {
    if (method === 'notifications/roots/list_changed') client.rootDirs = null;
    return;
  }

  try {
    if (method === 'initialize') {
      var clientProto = (req.params && req.params.protocolVersion) || '2024-11-05';
      var caps = req.params && req.params.capabilities;
      client = { roots: Boolean(caps && caps.roots), rootDirs: null };
      sendMessage({
        jsonrpc: '2.0',
        id: id,
        result: {
          protocolVersion: clientProto,
          capabilities: { tools: {} },
          serverInfo: {
            name: 'pasteshield-mcp',
            version: PasteShieldCore.VERSION
          }
        }
      });
    } else if (method === 'ping') {
      sendMessage({ jsonrpc: '2.0', id: id, result: {} });
    } else if (method === 'tools/list') {
      sendMessage({ jsonrpc: '2.0', id: id, result: { tools: TOOLS } });
    } else if (method === 'tools/call') {
      var res = await handleToolCall(req.params || {});
      sendMessage({ jsonrpc: '2.0', id: id, result: res });
    } else {
      sendMessage({
        jsonrpc: '2.0',
        id: id,
        error: { code: -32601, message: 'Method not found: ' + method }
      });
    }
  } catch (err) {
    sendMessage({
      jsonrpc: '2.0',
      id: id,
      /* node:coverage ignore next */ // every error thrown while handling a request is an Error with a message
      error: { code: -32603, message: err && err.message ? err.message : String(err) }
    });
  }
}

function startMcpServer(input) {
  var stdin = input || process.stdin;
  var buf = Buffer.alloc(0);
  var rpcQueue = Promise.resolve();
  function enqueueRpc(msgObj) {
    // an answer to roots/list must not wait behind the tool call that is waiting for it
    if (settleResponse(msgObj)) return;
    rpcQueue = rpcQueue.then(function () {
      return dispatchRpc(msgObj);
      /* node:coverage ignore next */ // dispatchRpc() catches every error itself; this only keeps the queue alive
    }).catch(function () {});
  }
  stdin.on('data', function (chunk) {
    buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    while (buf.length > 0) {
      var headerProbe = buf.slice(0, Math.min(buf.length, 64)).toString('utf8');
      if (/^Content-Length:/i.test(headerProbe)) {
        useContentLengthFraming = true;
        var sepIdx = buf.indexOf('\r\n\r\n');
        if (sepIdx === -1) return;
        var headerStr = buf.slice(0, sepIdx).toString('utf8');
        var m = headerStr.match(/Content-Length:\s*(\d+)/i);
        var bodyLen = m ? parseInt(m[1], 10) : 0;
        var totalNeeded = sepIdx + 4 + bodyLen;
        if (buf.length < totalNeeded) return;
        var bodyStr = buf.slice(sepIdx + 4, totalNeeded).toString('utf8');
        buf = buf.slice(totalNeeded);
        try { enqueueRpc(JSON.parse(bodyStr)); } catch (_e) {}
      } else {
        var nlIdx = buf.indexOf('\n');
        if (nlIdx === -1) return;
        var line = buf.slice(0, nlIdx).toString('utf8').trim();
        buf = buf.slice(nlIdx + 1);
        if (line) {
          try { enqueueRpc(JSON.parse(line)); } catch (_e) {}
        }
      }
    }
  });
}

if (require.main === module) {
  startMcpServer();
}

module.exports = { startMcpServer: startMcpServer, TOOLS: TOOLS, settings: settings, PACKAGE_ROOT: PACKAGE_ROOT };
