'use strict';

// Finds API keys written as plain text in the MCP config files of AI editors and agents (#133).
// Local only: files are read from disk, values are checked with the sanitizer core and shown masked.

var path = require('path');
var PasteShieldCore = require('./sanitizer-core');

var NOTES = {
  input: 'Fix replaces it with ${input:…}: VS Code asks for the value once and keeps it in secure storage.',
  env: 'Fix replaces it with ${env:NAME}: set NAME in your shell profile or system environment, then restart Cursor.',
  windsurf: 'Windsurf reads ${env:NAME} here: set NAME in your environment and reference it instead.',
  claudeCode: 'Claude Code expands ${NAME} in MCP configs: set NAME in your environment and reference it instead.',
  claudeDesktop: 'Claude Desktop has no variables here: move the key into the server\'s own env file or your OS keychain.',
  gemini: 'Gemini CLI expands $NAME in settings.json: set NAME in your environment and reference it instead.',
  codex: 'Codex can forward a variable from your shell with env_vars = ["NAME"] (bearer_token_env_var for HTTP servers).',
  backup: 'A backup that PasteShield 1.2.27 or earlier left in your project when it fixed this file. It still holds the old keys, and a .gitignore line for the config does not cover it: delete it or move it out of the project.'
};

// Fields whose values a client passes to the server or the network.
var MAP_FIELDS = ['env', 'headers', 'http_headers', 'auth'];
var STRING_FIELDS = ['url', 'serverUrl', 'httpUrl', 'command'];
var VARIABLE_RE = /^\s*(\$\{[^}]+\}|\$[A-Za-z_][A-Za-z0-9_]*)\s*$/;

/** The MCP config files of VS Code, Cursor, Windsurf, Claude Desktop, Claude Code, Gemini CLI and Codex. */
function candidateFiles(env) {
  var home = env.home;
  var platform = env.platform;
  var appData = env.appData || path.join(home, 'AppData', 'Roaming');
  var appDir = platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : platform === 'win32' ? appData : path.join(home, '.config');
  var list = [];
  function add(client, file, format, fix, note, scope) {
    if (list.some(function (c) { return c.file === file; })) return;
    list.push({ client: client, file: file, format: format, fix: fix, note: NOTES[note], scope: scope });
  }
  if (env.userDataDir) add('VS Code', path.join(env.userDataDir, 'mcp.json'), 'json', 'input', 'input', 'user');
  add('VS Code', path.join(appDir, 'Code', 'User', 'mcp.json'), 'json', 'input', 'input', 'user');
  add('Cursor', path.join(home, '.cursor', 'mcp.json'), 'json', 'env', 'env', 'user');
  add('Windsurf', path.join(home, '.codeium', 'windsurf', 'mcp_config.json'), 'json', null, 'windsurf', 'user');
  add('Claude Desktop', path.join(appDir, 'Claude', 'claude_desktop_config.json'), 'json', null, 'claudeDesktop', 'user');
  add('Claude Code', path.join(home, '.claude.json'), 'json', null, 'claudeCode', 'user');
  add('Gemini CLI', path.join(home, '.gemini', 'settings.json'), 'json', null, 'gemini', 'user');
  add('Codex', path.join(env.codexHome || path.join(home, '.codex'), 'config.toml'), 'toml', null, 'codex', 'user');
  (env.workspaceRoots || []).forEach(function (root) {
    add('VS Code', path.join(root, '.vscode', 'mcp.json'), 'json', 'input', 'input', 'workspace');
    add('Cursor', path.join(root, '.cursor', 'mcp.json'), 'json', 'env', 'env', 'workspace');
    add('VS Code', path.join(root, '.vscode', 'mcp.json.bak'), 'json', null, 'backup', 'workspace');
    add('Cursor', path.join(root, '.cursor', 'mcp.json.bak'), 'json', null, 'backup', 'workspace');
    add('Claude Code', path.join(root, '.mcp.json'), 'json', null, 'claudeCode', 'workspace');
    add('Gemini CLI', path.join(root, '.gemini', 'settings.json'), 'json', null, 'gemini', 'workspace');
    add('Codex', path.join(root, '.codex', 'config.toml'), 'toml', null, 'codex', 'workspace');
  });
  return list;
}

/** Parses JSON with comments and trailing commas (JSONC); string values keep their offsets in `text`. */
function parseJsonc(text) {
  var i = 0;
  function fail(what) {
    throw new SyntaxError(what + ' at offset ' + i);
  }
  function skip() {
    for (;;) {
      var m = /^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)/.exec(text.slice(i));
      if (!m) return;
      i += m[0].length;
    }
  }
  function string() {
    var m = /^"(?:[^"\\\n]|\\.)*"/.exec(text.slice(i));
    if (!m) fail('Bad string');
    var node = { type: 'string', value: JSON.parse(m[0]), start: i, end: i + m[0].length };
    i = node.end;
    return node;
  }
  function value() {
    skip();
    var ch = text[i];
    var start = i;
    if (ch === '"') return string();
    if (ch === '{' || ch === '[') {
      var isObject = ch === '{';
      var close = isObject ? '}' : ']';
      var node = isObject ? { type: 'object', props: [] } : { type: 'array', items: [] };
      i++;
      for (;;) {
        skip();
        if (text[i] === close) break;
        if (isObject) {
          var key = string();
          skip();
          if (text[i] !== ':') fail('Expected :');
          i++;
          node.props.push({ key: key.value, value: value() });
        } else {
          node.items.push(value());
        }
        skip();
        if (text[i] === ',') i++;
        else if (text[i] !== close) fail('Expected , or ' + close);
      }
      i++;
      node.start = start;
      node.end = i;
      return node;
    }
    var lit = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
    if (!lit) fail('Unexpected token');
    i += lit[0].length;
    return { type: 'literal', start: start, end: i };
  }
  var root = value();
  skip();
  if (i < text.length) fail('Unexpected text');
  return root;
}

function prop(node, key) {
  if (!node || node.type !== 'object') return undefined;
  for (var i = node.props.length - 1; i >= 0; i--) {
    if (node.props[i].key === key) return node.props[i].value;
  }
  return undefined;
}

function lineAt(text, offset) {
  return text.slice(0, offset).split('\n').length - 1;
}

/** Each server's checked values: { server, field, value, context, line, start, end, envName }. */
function jsonValues(text) {
  var root = parseJsonc(text);
  var groups = [prop(root, 'servers'), prop(root, 'mcpServers')];
  var projects = prop(root, 'projects');
  (projects && projects.type === 'object' ? projects.props : []).forEach(function (p) {
    groups.push(prop(p.value, 'mcpServers'));
  });
  var out = [];
  function push(server, field, node, context, envName) {
    if (node.type !== 'string') return;
    out.push({ server: server, field: field, value: node.value, context: context, line: lineAt(text, node.start),
      start: node.start, end: node.end, envName: envName });
  }
  groups.forEach(function (group) {
    if (!group || group.type !== 'object') return;
    group.props.forEach(function (s) {
      var name = s.key;
      MAP_FIELDS.forEach(function (field) {
        var map = prop(s.value, field);
        (map && map.type === 'object' ? map.props : []).forEach(function (p) {
          var sep = field === 'env' || field === 'auth' ? '=' : ': ';
          push(name, field + '.' + p.key, p.value, p.key + sep + p.value.value, p.key);
        });
      });
      var args = prop(s.value, 'args');
      (args && args.type === 'array' ? args.items : []).forEach(function (a, n) {
        var prev = args.items[n - 1];
        var flag = prev && prev.type === 'string' && /^-[^=\s]*$/.test(prev.value) ? prev.value + ' ' : '';
        push(name, 'args[' + n + ']', a, flag + a.value);
      });
      STRING_FIELDS.forEach(function (field) {
        var node = prop(s.value, field);
        if (node) push(name, field, node, node.value);
      });
    });
  });
  return out;
}

var TOML_STRING_RE = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;

function tomlString(m) {
  if (m[2] !== undefined) return m[2];
  try {
    return JSON.parse('"' + m[1] + '"');
  } catch (_e) {
    return m[1];
  }
}

/** The [mcp_servers.*] values of a Codex config.toml, read line by line (report only, so no offsets). */
function tomlValues(text) {
  var out = [];
  var table = null;
  var arrayKey = null;
  var argIndex = 0;
  var prevFlag = '';
  function addArgs(server, key, strings, line) {
    strings.forEach(function (m) {
      var v = tomlString(m);
      add(server, key + '[' + argIndex++ + ']', v, prevFlag + v, line);
      prevFlag = /^-[^=\s]*$/.test(v) ? v + ' ' : '';
    });
  }
  function add(server, field, value, context, line) {
    out.push({ server: server, field: field, value: value, context: context, line: line });
  }
  text.split(/\r?\n/).forEach(function (raw, line) {
    var t = raw.replace(/^\s+/, '');
    var header = /^\[\s*([^\]]+?)\s*\]\s*(#.*)?$/.exec(t);
    if (header) {
      arrayKey = null;
      var parts = header[1].match(/"[^"]*"|'[^']*'|[^.\s]+/g).map(function (p) { return p.replace(/^["']|["']$/g, ''); });
      table = parts[0] === 'mcp_servers' && parts.length >= 2 ? { server: parts[1], sub: parts.slice(2).join('.') } : null;
      return;
    }
    if (!table) return;
    if (arrayKey) {
      addArgs(table.server, arrayKey, Array.from(t.matchAll(TOML_STRING_RE)), line);
      if (/\]/.test(t.replace(TOML_STRING_RE, ''))) arrayKey = null;
      return;
    }
    var kv = /^("[^"]*"|'[^']*'|[A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(t);
    if (!kv) return;
    var key = kv[1].replace(/^["']|["']$/g, '');
    var rest = kv[2];
    if (table.sub) {
      var sub = Array.from(rest.matchAll(TOML_STRING_RE))[0];
      if (sub) add(table.server, table.sub + '.' + key, tomlString(sub), key + (table.sub === 'env' ? '=' : ': ') + tomlString(sub), line);
      return;
    }
    if (/^\{/.test(rest)) {
      var pairRe = /("[^"]*"|'[^']*'|[A-Za-z0-9_-]+)\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/g;
      Array.from(rest.matchAll(pairRe)).forEach(function (p) {
        var k = p[1].replace(/^["']|["']$/g, '');
        var v = tomlString(Array.from(p[2].matchAll(TOML_STRING_RE))[0]);
        add(table.server, key + '.' + k, v, k + (key === 'env' ? '=' : ': ') + v, line);
      });
      return;
    }
    if (/^\[/.test(rest)) {
      argIndex = 0;
      prevFlag = '';
      addArgs(table.server, key, Array.from(rest.matchAll(TOML_STRING_RE)), line);
      if (!/\]/.test(rest.replace(TOML_STRING_RE, ''))) arrayKey = key;
      return;
    }
    var single = Array.from(rest.matchAll(TOML_STRING_RE))[0];
    if (single) add(table.server, key, tomlString(single), tomlString(single), line);
  });
  return out;
}

/**
 * Literal keys in one config file. `options` are the sanitizer options. Returns { findings } or
 * { error } when the file can't be parsed (it is then never written).
 */
function scanConfig(text, candidate, options) {
  var values;
  try {
    values = candidate.format === 'toml' ? tomlValues(text) : jsonValues(text);
  } catch (e) {
    return { error: e.message };
  }
  var findings = [];
  values.forEach(function (v) {
    if (!v.value || VARIABLE_RE.test(v.value) || /\$\{(input|env):[^}]+\}/.test(v.value)) return;
    var vault = PasteShieldCore.createVault();
    var res = vault.sanitize(v.context, options);
    var sanitized = res.sanitizedText;
    if (res.totalRedactions === 0 || sanitized.endsWith(v.value)) return;
    var prefix = v.context.slice(0, v.context.length - v.value.length);
    // The value with its secrets as placeholders, so a fix can keep the readable part ("Bearer ", the URL).
    var masked = sanitized.indexOf(prefix) === 0 ? sanitized.slice(prefix.length) : '';
    var tokens = masked.match(/<[A-Z][A-Z0-9_]*_\d+>/g) || [];
    findings.push({
      client: candidate.client,
      file: candidate.file,
      server: v.server,
      field: v.field,
      line: v.line,
      start: v.start,
      end: v.end,
      envName: v.envName,
      categories: Object.keys(res.countsByCategory),
      masked: PasteShieldCore.maskSecretPreview(v.value),
      template: tokens.length === 1 ? masked : null,
      token: tokens.length === 1 ? tokens[0] : null
    });
  });
  return { findings: findings };
}

function slug(text, upper) {
  var s = String(text).replace(/[^A-Za-z0-9]+/g, upper ? '_' : '-').replace(/^[-_]+|[-_]+$/g, '');
  return upper ? s.toUpperCase() : s.toLowerCase();
}

function uniqueName(base, taken, sep) {
  var name = base;
  for (var n = 2; taken[name]; n++) name = base + sep + n;
  taken[name] = true;
  return name;
}

function replacementFor(f, reference) {
  return f.template !== null ? f.template.replace(f.token, reference) : reference;
}

/**
 * The text after a fix: each key becomes ${input:id} (VS Code, with a password input added) or ${env:NAME}
 * (Cursor). Returns null when the result would not parse. `names` lists the inputs or variables to set.
 */
function planFix(text, candidate, findings) {
  var root = parseJsonc(text);
  var taken = {};
  var inputs = candidate.fix === 'input' ? prop(root, 'inputs') : null;
  if (inputs && inputs.type !== 'array') return null;
  (inputs ? inputs.items : []).forEach(function (item) {
    var id = prop(item, 'id');
    if (id && id.type === 'string') taken[id.value] = true;
  });
  var edits = [];
  var names = [];
  var newInputs = [];
  findings.slice().sort(function (a, b) { return a.start - b.start; }).forEach(function (f) {
    var reference;
    if (candidate.fix === 'input') {
      var id = uniqueName(slug(f.server + '-' + f.field), taken, '-');
      reference = '${input:' + id + '}';
      newInputs.push({ type: 'promptString', id: id, description: f.server + ' ' + f.field + ' (moved here by PasteShield)', password: true });
      names.push(id);
    } else {
      var envName = uniqueName(f.field.indexOf('env.') === 0 ? f.envName : slug(f.server + '_' + f.field, true), taken, '_');
      reference = '${env:' + envName + '}';
      names.push(envName);
    }
    edits.push({ start: f.start, end: f.end, text: JSON.stringify(replacementFor(f, reference)) });
  });
  if (newInputs.length) {
    var entries = newInputs.map(function (inp) { return '\n    ' + JSON.stringify(inp); }).join(',');
    if (inputs) {
      var last = inputs.items[inputs.items.length - 1];
      edits.push(last ? { start: last.end, end: last.end, text: ',' + entries }
        : { start: inputs.start + 1, end: inputs.start + 1, text: entries + '\n  ' });
    } else {
      // Findings come from the root's servers, so the root object has at least one property after this one.
      edits.push({ start: root.start + 1, end: root.start + 1, text: '\n  "inputs": [' + entries + '\n  ],' });
    }
  }
  var out = text;
  edits.sort(function (a, b) { return b.start - a.start; }).forEach(function (e) {
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
  });
  try {
    parseJsonc(out);
  } catch (_e) {
    return null;
  }
  return { text: out, names: names };
}

/** The candidate for a file the editor opened or saved, if it is one of the MCP config files. */
function candidateFor(filePath, candidates) {
  var norm = path.resolve(filePath);
  for (var i = 0; i < candidates.length; i++) {
    if (path.resolve(candidates[i].file) === norm) return candidates[i];
  }
  return undefined;
}

module.exports = {
  candidateFiles: candidateFiles,
  candidateFor: candidateFor,
  parseJsonc: parseJsonc,
  jsonValues: jsonValues,
  tomlValues: tomlValues,
  scanConfig: scanConfig,
  planFix: planFix
};
