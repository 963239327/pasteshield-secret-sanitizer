'use strict';

// Shared test helpers: scratch dirs inside test/ (never the OS temp dir), output capture, temporary
// stubs, fresh module instances and a child-process runner for the CLI / MCP entry points.

var fs = require('node:fs');
var path = require('node:path');
var childProcess = require('node:child_process');
var test = require('node:test');

var ROOT = path.join(__dirname, '..', '..');
var CORE_PATH = path.join(ROOT, 'sanitizer-core.js');
var CLI_PATH = path.join(ROOT, 'bin', 'pasteshield-cli.js');
var MCP_PATH = path.join(ROOT, 'bin', 'pasteshield-mcp.js');
var PRELOAD_OFFLINE = path.join(__dirname, 'preload-offline.js');

// Safety net: code under test that reaches for fetch without a test-provided fake gets an error
// (PasteShield reports it as `network_error`) instead of the real network.
globalThis.fetch = function () {
  return Promise.reject(new Error('PasteShield tests never use the real network'));
};

/** A scratch directory for one test file, removed when the file's tests finish. Call at the top level. */
function scratchDir(label) {
  var dir = fs.mkdtempSync(path.join(ROOT, 'test', '.scratch-' + label + '-'));
  test.after(function () {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** Writes files (relative path -> content) under `dir`, creating folders. */
function writeTree(dir, files) {
  Object.keys(files).forEach(function (rel) {
    var file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, files[rel]);
  });
  return dir;
}

/** Temporarily replaces `obj[key]` while `fn` runs (sync or async). */
async function withReplaced(obj, key, value, fn) {
  var had = Object.prototype.hasOwnProperty.call(obj, key);
  var saved = Object.getOwnPropertyDescriptor(obj, key);
  if (value === undefined) delete obj[key];
  else obj[key] = value;
  try {
    return await fn();
  } finally {
    if (had) Object.defineProperty(obj, key, saved);
    else delete obj[key];
  }
}

function withFetch(fetchImpl, fn) {
  return withReplaced(globalThis, 'fetch', fetchImpl, fn);
}

async function withEnv(vars, fn) {
  var saved = {};
  Object.keys(vars).forEach(function (k) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  });
  try {
    return await fn();
  } finally {
    Object.keys(saved).forEach(function (k) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    });
  }
}

/** Serves `input` (a string, or an Error to throw) as the contents of stdin (fd 0). */
function withStdin(input, fn) {
  var realRead = fs.readFileSync;
  return withReplaced(fs, 'readFileSync', function (file) {
    if (file === 0) {
      if (input instanceof Error) throw input;
      return input;
    }
    return realRead.apply(fs, arguments);
  }, fn);
}

/**
 * Captures the strings written to process.stdout / process.stderr while `fn(capture)` runs.
 * The test runner reports through stdout with Buffers, so those pass through untouched.
 * `capture.until(check)` resolves once `check()` is true after a write (rejects after 5 s).
 */
async function captureOutput(fn) {
  var chunks = { stdout: [], stderr: [] };
  var waiters = [];
  var capture = {
    get stdout() { return chunks.stdout.join(''); },
    get stderr() { return chunks.stderr.join(''); },
    until: function (check) {
      if (check()) return Promise.resolve();
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () {
          reject(new Error('expected output did not arrive; stdout so far:\n' + capture.stdout));
        }, 5000);
        waiters.push({ check: check, resolve: function () { clearTimeout(timer); resolve(); } });
      });
    }
  };
  var restores = ['stdout', 'stderr'].map(function (name) {
    var stream = process[name];
    var had = Object.prototype.hasOwnProperty.call(stream, 'write');
    var original = stream.write;
    stream.write = function (chunk) {
      if (typeof chunk !== 'string') return original.apply(this, arguments);
      chunks[name].push(chunk);
      waiters = waiters.filter(function (w) {
        if (!w.check()) return true;
        w.resolve();
        return false;
      });
      return true;
    };
    return function () {
      if (had) stream.write = original;
      else delete stream.write;
    };
  });
  try {
    var result = await fn(capture);
    return { result: result, stdout: capture.stdout, stderr: capture.stderr };
  } finally {
    restores.forEach(function (restore) { restore(); });
  }
}

/**
 * Loads a new instance of a module (own module-level state), optionally with some globals hidden or
 * defined during the load — e.g. to run sanitizer-core.js the way an engine without `globalThis` would.
 */
function loadFresh(modulePath, opts) {
  var hide = (opts && opts.hideGlobals) || [];
  var define = (opts && opts.defineGlobals) || {};
  var g = globalThis;
  var saved = hide.map(function (name) { return [name, Object.getOwnPropertyDescriptor(g, name)]; });
  var previous = require.cache[modulePath];
  delete require.cache[modulePath];
  hide.forEach(function (name) { delete g[name]; });
  Object.keys(define).forEach(function (name) { g[name] = define[name]; });
  try {
    return require(modulePath);
  } finally {
    saved.forEach(function (entry) { Object.defineProperty(g, entry[0], entry[1]); });
    Object.keys(define).forEach(function (name) { delete g[name]; });
    if (previous) require.cache[modulePath] = previous;
    else delete require.cache[modulePath];
  }
}

/** Runs `node --require preload-offline.js <args>`: fetch is always the fake Gumroad API. */
/** Runs fn with placeholders counted from 1, for code that starts at a random number (#218). */
function countFromOne(fn) {
  var core = require('../../sanitizer-core');
  var real = core.randomFirstNumber;
  core.randomFirstNumber = function () { return 1; };
  try {
    return fn();
  } finally {
    core.randomFirstNumber = real;
  }
}

function runNode(args, opts) {
  opts = opts || {};
  var env = Object.assign({}, process.env);
  delete env.PASTESHIELD_LICENSE; // the developer's own key must never change test results
  Object.keys(opts.env || {}).forEach(function (k) {
    if (opts.env[k] === undefined) delete env[k];
    else env[k] = opts.env[k];
  });
  var res = childProcess.spawnSync(process.execPath, ['--require', PRELOAD_OFFLINE].concat(args), {
    cwd: opts.cwd || ROOT,
    env: env,
    input: opts.input,
    encoding: 'utf8',
    timeout: 120000 // a busy Mac needs over 20 s for the 1 MB diff
  });
  if (res.error) throw res.error;
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function runCli(args, opts) {
  return runNode([CLI_PATH].concat(args), opts);
}

/** The start of a PNG file, as a string: what the readers take for binary. */
var BINARY_HEAD = '\u0089PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR\u0000\u0000\u0001\u0002\b\u0006\u0000\u0000';

module.exports = {
  BINARY_HEAD: BINARY_HEAD,
  ROOT: ROOT,
  CORE_PATH: CORE_PATH,
  CLI_PATH: CLI_PATH,
  MCP_PATH: MCP_PATH,
  scratchDir: scratchDir,
  writeTree: writeTree,
  withReplaced: withReplaced,
  withFetch: withFetch,
  withEnv: withEnv,
  withStdin: withStdin,
  captureOutput: captureOutput,
  loadFresh: loadFresh,
  countFromOne: countFromOne,
  runNode: runNode,
  runCli: runCli
};
