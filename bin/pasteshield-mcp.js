#!/usr/bin/env node
/**
 * PasteShield MCP Server (Model Context Protocol — Zero-Dependency stdio JSON-RPC 2.0)
 * Exposes 100% local, zero-network secret sanitization, restoration, and audit tools
 * for Claude Desktop, Cursor, Windsurf, VS Code Copilot, and Zed.
 *
 * Run with zero install via GitHub npx:
 *   npx -y github:963239327/pasteshield-secret-sanitizer --mcp
 */
'use strict';

var fs = require('fs');
var path = require('path');
var PasteShieldCore = require('../sanitizer-core');

var sessionVault = PasteShieldCore.createVault();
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
    description: 'Scan a local file or directory for exposed credentials and return ONLY masked previews (never raw secret values). Supports Pro companyDomains and customPatterns when unlocked with a Gumroad license.',
    inputSchema: {
      type: 'object',
      properties: {
        targetPath: { type: 'string', description: 'Local file or directory path to audit (defaults to current working directory).' },
        companyDomains: { type: 'array', items: { type: 'string' }, description: '[Pro] Internal company domains to detect during workspace audit.' },
        customPatterns: { type: 'array', items: { type: 'string' }, description: '[Pro] Custom regex rules ("LABEL::pattern" or domain strings) to detect.' },
        licenseKey: { type: 'string', description: '[Optional Pro] Gumroad license key (or set $PASTESHIELD_LICENSE).' }
      }
    }
  }
];

var SKIP_DIRS = { '.git': true, 'node_modules': true, 'dist': true, 'build': true, '.next': true, 'vendor': true };

function collectFiles(target, acc) {
  if (!fs.existsSync(target) || acc.length >= 200) return;
  var st = fs.statSync(target);
  if (st.isFile()) {
    if (st.size <= 512 * 1024) acc.push(target);
    return;
  }
  if (st.isDirectory()) {
    var entries = fs.readdirSync(target);
    for (var i = 0; i < entries.length; i++) {
      if (SKIP_DIRS[entries[i]]) continue;
      collectFiles(path.join(target, entries[i]), acc);
      if (acc.length >= 200) break;
    }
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

/**
 * restore_snippet writes the restored text to a file instead of answering with it: an MCP tool
 * result goes straight into the model context, which is exactly where the secrets must not go (#6).
 * The file must stay inside the workspace root, also after following symlinks.
 */
function resolveRestoreTarget(outputPath) {
  var root = path.resolve(process.env.PASTESHIELD_WORKSPACE_ROOT || process.cwd());
  if (path.dirname(root) === root) {
    throw new Error('restore_snippet needs a workspace root: start the server in your project folder or set PASTESHIELD_WORKSPACE_ROOT.');
  }
  var raw = String(outputPath || '').trim();
  if (!raw) {
    throw new Error('restore_snippet needs outputPath, a file inside ' + root + ' that receives the restored text (secrets are never returned to the model).');
  }
  var file = path.resolve(root, raw);
  var outside = new Error('restore_snippet refuses to write outside the workspace root ' + root + ': ' + raw);
  if (!isInside(root, file)) throw outside;
  var realRoot = fs.realpathSync(root);
  var existing = file;
  while (!pathExists(existing)) existing = path.dirname(existing);
  var realFile = path.join(fs.realpathSync(existing), path.relative(existing, file));
  if (!isInside(realRoot, realFile)) throw outside;
  fs.mkdirSync(path.dirname(realFile), { recursive: true });
  return { file: realFile, relative: path.relative(realRoot, realFile) };
}

async function handleToolCall(params) {
  var name = params && params.name;
  var args = (params && params.arguments) || {};
  await ensureMcpLicense(args.licenseKey);

  if (name === 'sanitize_snippet') {
    var res = sessionVault.sanitize(String(args.text || ''), {
      redactEmails: args.redactEmails !== false,
      redactInternalIps: args.redactInternalIps !== false,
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
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
  }

  if (name === 'restore_snippet') {
    var target = resolveRestoreTarget(args.outputPath);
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
    var rootTarget = path.resolve(String(args.targetPath || process.cwd()));
    var files = [];
    collectFiles(rootTarget, files);
    var auditVault = PasteShieldCore.createVault();
    if (sessionVault.isPro() && lastVerifiedMcpKey) {
      await auditVault.verifyGumroadLicense(lastVerifiedMcpKey);
    }
    var scanOpts = {
      redactEmails: false,
      redactInternalIps: false,
      companyDomains: Array.isArray(args.companyDomains) ? args.companyDomains : [],
      customPatterns: Array.isArray(args.customPatterns) ? args.customPatterns : []
    };
    var findings = [];
    for (var i = 0; i < files.length; i++) {
      var content = '';
      try { content = fs.readFileSync(files[i], 'utf8'); } catch (_e) { continue; }
      if (content.indexOf('\u0000') !== -1) continue;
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
        text: JSON.stringify({
          scannedFiles: files.length,
          findingsCount: findings.length,
          proActive: auditVault.isPro(),
          findings: findings.slice(0, 100),
          proUpgradeNote: 'Get PasteShield VS Code / Open VSX extension or Pro custom corporate domain rules at https://963239327.github.io/craftleaf-studio/extensions/pasteshield/'
        }, null, 2)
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

  // Notifications have no id and require no response
  if (id === undefined || id === null) return;

  try {
    if (method === 'initialize') {
      var clientProto = (req.params && req.params.protocolVersion) || '2024-11-05';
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

module.exports = { startMcpServer: startMcpServer, TOOLS: TOOLS };
