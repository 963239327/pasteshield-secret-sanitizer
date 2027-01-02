'use strict';

// MCP server tests. Each session loads a fresh bin/pasteshield-mcp.js (own vault, license and framing
// state), feeds JSON-RPC through a fake stdin and reads the replies written to stdout. The Gumroad API
// is the fake one; the real entry point is also started once as a child process.

var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var EventEmitter = require('node:events');

var h = require('./helpers/harness');
var F = require('./helpers/fixtures');
var gumroadFake = require('./helpers/fake-gumroad');

var KEYS = gumroadFake.KEYS;
var SCRATCH = h.scratchDir('mcp');
var VERSION = JSON.parse(fs.readFileSync(path.join(h.ROOT, 'package.json'), 'utf8')).version;

delete process.env.PASTESHIELD_LICENSE; // the developer's own key must never change test results
process.env.PASTESHIELD_WORKSPACE_ROOT = SCRATCH; // restore_snippet writes its files here
delete process.env.COPILOT_SESSION_CWD; // set when the tests run inside a Copilot CLI session

/** Splits stdout into JSON-RPC messages, newline-delimited or Content-Length framed (byte lengths). */
function parseMessages(text) {
  var buf = Buffer.from(text, 'utf8');
  var out = [];
  while (buf.length) {
    var head = /^Content-Length: (\d+)\r\n\r\n/.exec(buf.toString('latin1', 0, Math.min(buf.length, 64)));
    if (head) {
      var end = head[0].length + Number(head[1]);
      if (buf.length < end) break;
      out.push(JSON.parse(buf.slice(head[0].length, end).toString('utf8')));
      buf = buf.slice(end);
    } else {
      var nl = buf.indexOf('\n');
      if (nl === -1) break;
      out.push(JSON.parse(buf.slice(0, nl).toString('utf8')));
      buf = buf.slice(nl + 1);
    }
  }
  return out;
}

/** Runs `fn(io)` against a fresh server instance, placeholders counted from 1; io.replies(n) waits for n replies. */
function session(fn) {
  var mcp = h.countFromOne(function () { return h.loadFresh(h.MCP_PATH); });
  var stdin = new EventEmitter();
  mcp.startMcpServer(stdin);
  return h.captureOutput(function (capture) {
    var io = {
      chunk: function (data) { stdin.emit('data', data); },
      write: function (text) { stdin.emit('data', Buffer.from(text, 'utf8')); },
      send: function (msg) { io.write(JSON.stringify(msg) + '\n'); },
      call: function (id, name, args) {
        io.send({ jsonrpc: '2.0', id: id, method: 'tools/call', params: { name: name, arguments: args } });
      },
      raw: function () { return capture.stdout; },
      replies: async function (n) {
        await capture.until(function () { return parseMessages(capture.stdout).length >= n; });
        return parseMessages(capture.stdout);
      }
    };
    return fn(io, mcp);
  });
}

function toolPayload(reply) {
  return JSON.parse(reply.result.content[0].text);
}

function framed(msg) {
  var body = JSON.stringify(msg);
  return 'Content-Length: ' + Buffer.byteLength(body, 'utf8') + '\r\n\r\n' + body;
}

test.describe('JSON-RPC protocol', function () {
  test('initialize echoes the client protocol version (default 2024-11-05) and names the server', async function () {
    await session(async function (io) {
      io.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
      io.send({ jsonrpc: '2.0', id: 2, method: 'initialize' });
      var replies = await io.replies(2);
      assert.deepEqual(replies[0], {
        jsonrpc: '2.0',
        id: 1,
        result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'pasteshield-mcp', version: VERSION } }
      });
      assert.equal(replies[1].result.protocolVersion, '2024-11-05');
    });
  });

  test('ping, tools/list and unknown methods', async function () {
    await session(async function (io) {
      io.send({ jsonrpc: '2.0', id: 'a', method: 'ping' });
      io.send({ jsonrpc: '2.0', id: 'b', method: 'tools/list' });
      io.send({ jsonrpc: '2.0', id: 'c', method: 'resources/list' });
      var replies = await io.replies(3);
      assert.deepEqual(replies[0], { jsonrpc: '2.0', id: 'a', result: {} });
      var tools = replies[1].result.tools;
      assert.deepEqual(tools.map(function (t) { return t.name; }), ['sanitize_snippet', 'restore_snippet', 'audit_workspace_secrets']);
      assert.deepEqual(tools[0].inputSchema.required, ['text']);
      assert.deepEqual(tools[1].inputSchema.required, ['text', 'outputPath']);
      assert.equal(tools[2].inputSchema.required, undefined);
      assert.deepEqual(replies[2], { jsonrpc: '2.0', id: 'c', error: { code: -32601, message: 'Method not found: resources/list' } });
    });
  });

  test('notifications, null ids, non-objects, malformed JSON and blank lines get no reply', async function () {
    await session(async function (io) {
      io.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      io.send({ jsonrpc: '2.0', id: null, method: 'ping' });
      io.write('42\nnull\n{oops\n\n   \n');
      io.send({ jsonrpc: '2.0', id: 9, method: 'ping' });
      var replies = await io.replies(1);
      assert.deepEqual(replies, [{ jsonrpc: '2.0', id: 9, result: {} }]);
    });
  });

  test('a line-delimited request split across chunks (bytes or strings) is answered once complete', async function () {
    await session(async function (io) {
      io.write('{"jsonrpc":"2.0","id":1,');
      io.chunk('"method":"ping"}');
      assert.equal(io.raw(), '', 'no reply before the newline');
      io.write('\n');
      assert.deepEqual(await io.replies(1), [{ jsonrpc: '2.0', id: 1, result: {} }]);
    });
  });

  test('Content-Length framing: header and body may arrive in pieces, and replies use the same framing', async function () {
    await session(async function (io) {
      var request = framed({ jsonrpc: '2.0', id: 7, method: 'ping' });
      var headerEnd = request.indexOf('\r\n\r\n');
      io.write(request.slice(0, headerEnd + 2));
      io.write(request.slice(headerEnd + 2, headerEnd + 10));
      assert.equal(io.raw(), '', 'no reply before the whole body arrived');
      io.write(request.slice(headerEnd + 10) + framed({ jsonrpc: '2.0', id: 8, method: 'ping' }));
      var replies = await io.replies(2);
      assert.deepEqual(replies.map(function (r) { return r.id; }), [7, 8]);
      assert.ok(io.raw().startsWith('Content-Length: 36\r\n\r\n{"jsonrpc":"2.0","id":7,"result":{}}'));
    });
  });

  test('Content-Length replies count bytes, not characters', async function () {
    await session(async function (io) {
      io.write(framed({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'sanitize_snippet', arguments: { text: 'owner ' + F.EMAIL } } }));
      io.write(framed({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'restore_snippet', arguments: { text: 'ünïcödé <EMAIL_1>', outputPath: 'ünïcödé.txt' } } }));
      var replies = await io.replies(2);
      assert.equal(toolPayload(replies[1]).writtenTo, 'ünïcödé.txt');
      assert.equal(fs.readFileSync(path.join(SCRATCH, 'ünïcödé.txt'), 'utf8'), 'ünïcödé ' + F.EMAIL);
    });
  });

  test('a framed message with a bad length header or a non-JSON body is skipped', async function () {
    await session(async function (io) {
      io.write('Content-Length: abc\r\n\r\n' + 'Content-Length: 5\r\n\r\n{oops' + framed({ jsonrpc: '2.0', id: 3, method: 'ping' }));
      assert.deepEqual(await io.replies(1), [{ jsonrpc: '2.0', id: 3, result: {} }]);
    });
  });

  test('unknown tools and calls without params are reported as JSON-RPC errors', async function () {
    await session(async function (io) {
      io.call(1, 'nope', {});
      io.send({ jsonrpc: '2.0', id: 2, method: 'tools/call' });
      var replies = await io.replies(2);
      assert.deepEqual(replies[0].error, { code: -32603, message: 'Unknown tool: nope' });
      assert.deepEqual(replies[1].error, { code: -32603, message: 'Unknown tool: undefined' });
    });
  });
});

var ENTROPY_LINE = require('./helpers/entropy-corpus').SECRETS[4].line;

test.describe('sanitize_snippet and restore_snippet', function () {
  test('personal data (#90): cards on and phones off by default, both switchable per call', async function () {
    await session(async function (io) {
      io.call(1, 'sanitize_snippet', { text: 'card 4111111111111111 tel +44 20 7946 0958' });
      io.call(2, 'sanitize_snippet', { text: 'card 4111111111111111 tel +44 20 7946 0958', redactPersonalData: false, redactPhones: true });
      var replies = await io.replies(2);
      assert.equal(toolPayload(replies[0]).sanitizedText, 'card <CARD_NUMBER_1> tel +44 20 7946 0958');
      assert.equal(toolPayload(replies[1]).sanitizedText, 'card 4111111111111111 tel <PHONE_1>');
    });
  });

  test('redact into the session vault and restore from it', async function () {
    await session(async function (io) {
      io.call(1, 'sanitize_snippet', { text: 'OPENAI_API_KEY=' + F.OPENAI_KEY + '\nowner ' + F.EMAIL + ' at 10.1.2.3' });
      io.call(2, 'sanitize_snippet', { text: 'cc ops@example.net at 10.9.9.9 ' + ENTROPY_LINE, redactEmails: false, redactInternalIps: false, entropyDetection: false });
      io.call(3, 'restore_snippet', { text: 'key=<OPENAI_KEY_1> to &lt;EMAIL_1&gt;, unknown %3CEMAIL_7%3E', outputPath: 'out/restored.env' });
      io.send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'sanitize_snippet' } });
      io.call(5, 'restore_snippet', { outputPath: 'out/empty.txt' });
      var replies = await io.replies(5);
      var first = toolPayload(replies[0]);
      assert.equal(first.sanitizedText, 'OPENAI_API_KEY=<OPENAI_KEY_1>\nowner <EMAIL_1> at <INTERNAL_IP_1>');
      assert.equal(first.redactionCount, 3);
      assert.equal(first.proActive, false);
      assert.equal(first.activeVaultPlaceholders, 3);
      assert.deepEqual(first.categoriesDetected, { OPENAI_KEY: 1, EMAIL: 1, INTERNAL_IP: 1 }, '#3');
      var second = toolPayload(replies[1]);
      assert.equal(second.sanitizedText, 'cc ops@example.net at 10.9.9.9 ' + ENTROPY_LINE);
      assert.equal(second.activeVaultPlaceholders, 3);
      assert.deepEqual(second.categoriesDetected, {}, '#3');
      assert.deepEqual(toolPayload(replies[2]), {
        writtenTo: path.join('out', 'restored.env'),
        restoredCount: 2,
        unresolvedPlaceholders: ['<EMAIL_7>'],
        note: 'The restored text was written locally and is not included in this result, so the secrets stay out of the model context.'
      });
      assert.equal(fs.readFileSync(path.join(SCRATCH, 'out', 'restored.env'), 'utf8'), 'key=' + F.OPENAI_KEY + ' to ' + F.EMAIL + ', unknown %3CEMAIL_7%3E');
      assert.ok(!io.raw().slice(io.raw().indexOf('"id":3')).includes(F.OPENAI_KEY), 'the restore reply never carries the secret (#6)');
      assert.equal(toolPayload(replies[3]).sanitizedText, '');
      assert.equal(fs.readFileSync(path.join(SCRATCH, 'out', 'empty.txt'), 'utf8'), '');
    });
  });

  test('restore_snippet refuses targets outside the workspace root, symlink escapes and a filesystem-root workspace (#6)', async function () {
    var outsideDir = fs.mkdtempSync(path.join(SCRATCH, 'outside-'));
    var root = fs.mkdtempSync(path.join(SCRATCH, 'root-'));
    fs.symlinkSync(outsideDir, path.join(root, 'link'));
    fs.symlinkSync(path.join(outsideDir, 'gone.txt'), path.join(root, 'dangling.txt'));
    fs.writeFileSync(path.join(root, 'keep.txt'), 'old');
    await h.withEnv({ PASTESHIELD_WORKSPACE_ROOT: root }, async function () {
      await session(async function (io) {
        io.call(1, 'sanitize_snippet', { text: 'OPENAI_API_KEY=' + F.OPENAI_KEY });
        io.call(2, 'restore_snippet', { text: '<OPENAI_KEY_1>' });
        io.call(3, 'restore_snippet', { text: '<OPENAI_KEY_1>', outputPath: '../escape.txt' });
        io.call(4, 'restore_snippet', { text: '<OPENAI_KEY_1>', outputPath: '.' });
        io.call(5, 'restore_snippet', { text: '<OPENAI_KEY_1>', outputPath: 'link/new/x.txt' });
        io.call(6, 'restore_snippet', { text: '<OPENAI_KEY_1>', outputPath: 'dangling.txt' });
        io.call(7, 'restore_snippet', { text: 'k=<OPENAI_KEY_1>', outputPath: path.join(root, 'keep.txt') });
        var replies = await io.replies(7);
        assert.match(replies[1].error.message, /needs outputPath/);
        assert.match(replies[2].error.message, /refuses to write outside the workspace root/);
        assert.match(replies[3].error.message, /refuses to write outside the workspace root/);
        assert.match(replies[4].error.message, /refuses to write outside the workspace root/);
        assert.match(replies[5].error.message, /ENOENT/);
        assert.equal(toolPayload(replies[6]).writtenTo, 'keep.txt');
        assert.ok(!io.raw().includes(F.OPENAI_KEY), 'no reply carries the secret');
      });
    });
    assert.deepEqual(fs.readdirSync(outsideDir), []);
    assert.equal(fs.existsSync(path.join(SCRATCH, 'escape.txt')), false);
    assert.equal(fs.readFileSync(path.join(root, 'keep.txt'), 'utf8'), 'k=' + F.OPENAI_KEY);
    await h.withEnv({ PASTESHIELD_WORKSPACE_ROOT: path.parse(SCRATCH).root }, async function () {
      await session(async function (io) {
        io.call(1, 'restore_snippet', { text: 'x', outputPath: 'x.txt' });
        assert.match((await io.replies(1))[0].error.message, /needs a workspace root/);
      });
    });
    await h.withEnv({ PASTESHIELD_WORKSPACE_ROOT: undefined }, async function () {
      await h.withReplaced(process, 'cwd', function () { return root; }, async function () {
        await session(async function (io) {
          io.call(1, 'restore_snippet', { text: 'y', outputPath: 'from-cwd.txt' });
          assert.equal(toolPayload((await io.replies(1))[0]).writtenTo, 'from-cwd.txt');
        });
      });
    });
    assert.equal(fs.readFileSync(path.join(root, 'from-cwd.txt'), 'utf8'), 'y');
  });

  test('started in its own folder (a plugin host), it asks the client for its workspace (MCP roots) or refuses', async function () {
    var root = fs.mkdtempSync(path.join(SCRATCH, 'roots-'));
    var other = fs.mkdtempSync(path.join(SCRATCH, 'roots-other-'));
    var url = require('node:url');
    var INIT = { jsonrpc: '2.0', id: 0, method: 'initialize', params: { capabilities: { roots: { listChanged: true } } } };
    await h.withEnv({ PASTESHIELD_WORKSPACE_ROOT: undefined }, async function () {
      await h.withReplaced(process, 'cwd', function () { return h.ROOT; }, async function () {
        await session(async function (io) {
          io.call(1, 'restore_snippet', { text: 'x', outputPath: 'x.txt' });
          io.send({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { capabilities: {} } });
          io.call(3, 'audit_workspace_secrets', {});
          var replies = await io.replies(3);
          assert.match(replies[0].error.message, /restore_snippet needs a workspace root/);
          assert.match(replies[2].error.message, /audit_workspace_secrets needs a workspace root/);
          assert.ok(!io.raw().includes('roots/list'), 'a client without roots is never asked');
        });

        await session(async function (io) {
          function lastRequest(msgs) { return msgs.filter(function (m) { return m.method === 'roots/list'; }).pop(); }
          io.send(INIT);
          io.call(1, 'restore_snippet', { text: 'a', outputPath: 'a.txt' });
          var ask = lastRequest(await io.replies(2));
          assert.match(String(ask.id), /^pasteshield-roots-/);
          io.send({ jsonrpc: '2.0', id: ask.id, result: { roots: [null, { uri: 42 }, { uri: 'https://example.com/repo' }, { uri: url.pathToFileURL(root).href }, { uri: url.pathToFileURL(other).href }] } });
          assert.equal(toolPayload((await io.replies(3))[2]).writtenTo, 'a.txt');
          io.call(2, 'restore_snippet', { text: 'b', outputPath: 'b.txt' });
          assert.equal(toolPayload((await io.replies(4))[3]).writtenTo, 'b.txt');
          assert.equal(io.raw().split('roots/list').length - 1, 1, 'the answer is kept until the roots change');

          io.send({ jsonrpc: '2.0', method: 'notifications/roots/list_changed' });
          io.call(3, 'restore_snippet', { text: 'c', outputPath: 'c.txt' });
          ask = lastRequest(await io.replies(5));
          io.send({ jsonrpc: '2.0', id: ask.id, error: { code: -32603, message: 'no roots' } });
          assert.match((await io.replies(6))[5].error.message, /needs a workspace root/);
          io.send({ jsonrpc: '2.0', method: 'notifications/roots/list_changed' });
          io.call(4, 'restore_snippet', { text: 'c', outputPath: 'c.txt' });
          ask = lastRequest(await io.replies(7));
          io.send({ jsonrpc: '2.0', id: ask.id, result: { roots: [{ uri: url.pathToFileURL(path.parse(root).root).href }] } });
          assert.match((await io.replies(8))[7].error.message, /needs a workspace root/);
        });

        await session(async function (io, mcp) {
          mcp.settings.rootsTimeoutMs = 10;
          io.send(INIT);
          io.call(1, 'restore_snippet', { text: 'd', outputPath: 'd.txt' });
          var msgs = await io.replies(3);
          assert.match(msgs[2].error.message, /needs a workspace root/, 'a client that never answers is refused');
          io.send({ jsonrpc: '2.0', id: msgs[1].id, result: { roots: [{ uri: url.pathToFileURL(root).href }] } });
          io.send({ jsonrpc: '2.0', id: 9, method: 'ping' });
          assert.deepEqual((await io.replies(4))[3], { jsonrpc: '2.0', id: 9, result: {} }, 'the late answer gets no reply');
        });
      });
    });
    assert.deepEqual(fs.readdirSync(root).sort(), ['a.txt', 'b.txt']);
    assert.deepEqual(fs.readdirSync(other), []);
    assert.deepEqual(fs.readdirSync(h.ROOT).filter(function (f) { return /^[a-d]\.txt$/.test(f); }), []);
  });

  test('started in its own folder by Copilot CLI, it uses the session folder ($COPILOT_SESSION_CWD, #87)', async function () {
    var root = fs.mkdtempSync(path.join(SCRATCH, 'copilot-session-'));
    fs.writeFileSync(path.join(root, '.env'), 'OPENAI_API_KEY=' + F.OPENAI_KEY + '\n');
    await h.withEnv({ PASTESHIELD_WORKSPACE_ROOT: undefined, COPILOT_SESSION_CWD: root }, async function () {
      await h.withReplaced(process, 'cwd', function () { return h.ROOT; }, async function () {
        await session(async function (io) {
          io.send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { capabilities: { roots: { listChanged: true } } } });
          io.call(1, 'restore_snippet', { text: 'k', outputPath: 'k.txt' });
          io.call(2, 'audit_workspace_secrets', {});
          var replies = await io.replies(3);
          assert.equal(toolPayload(replies[1]).writtenTo, 'k.txt');
          assert.equal(toolPayload(replies[2]).findingsCount, 1);
          assert.ok(!io.raw().includes('roots/list'), 'the session folder answers before MCP roots');
        });
      });
    });
    assert.equal(fs.readFileSync(path.join(root, 'k.txt'), 'utf8'), 'k');
    var refused = [h.ROOT, path.parse(root).root, 'relative/dir', '${COPILOT_SESSION_CWD}'];
    for (var i = 0; i < refused.length; i++) {
      await h.withEnv({ PASTESHIELD_WORKSPACE_ROOT: undefined, COPILOT_SESSION_CWD: refused[i] }, async function () {
        await h.withReplaced(process, 'cwd', function () { return h.ROOT; }, async function () {
          await session(async function (io) {
            io.call(1, 'restore_snippet', { text: 'x', outputPath: 'x.txt' });
            assert.match((await io.replies(1))[0].error.message, /needs a workspace root/);
          });
        });
      });
    }
    await h.withEnv({ PASTESHIELD_WORKSPACE_ROOT: undefined, COPILOT_SESSION_CWD: path.join(root, 'elsewhere') }, async function () {
      await h.withReplaced(process, 'cwd', function () { return root; }, async function () {
        await session(async function (io) {
          io.call(1, 'restore_snippet', { text: 'w', outputPath: 'w.txt' });
          assert.equal(toolPayload((await io.replies(1))[0]).writtenTo, 'w.txt', 'a usable server folder wins');
        });
      });
    });
    assert.equal(fs.readFileSync(path.join(root, 'w.txt'), 'utf8'), 'w');
  });

  test('a host variable left unexpanded in PASTESHIELD_WORKSPACE_ROOT counts as unset', async function () {
    var root = fs.mkdtempSync(path.join(SCRATCH, 'unexpanded-'));
    await h.withEnv({ PASTESHIELD_WORKSPACE_ROOT: '${workspaceFolder}' }, async function () {
      await h.withReplaced(process, 'cwd', function () { return root; }, async function () {
        await session(async function (io) {
          io.call(1, 'restore_snippet', { text: 'z', outputPath: 'z.txt' });
          assert.equal(toolPayload((await io.replies(1))[0]).writtenTo, 'z.txt');
        });
      });
    });
    assert.equal(fs.readFileSync(path.join(root, 'z.txt'), 'utf8'), 'z');
    await h.withEnv({ PASTESHIELD_WORKSPACE_ROOT: undefined }, async function () {
      await h.withReplaced(process, 'cwd', function () { return path.join(root, 'deleted'); }, async function () {
        await session(async function (io) {
          io.call(1, 'restore_snippet', { text: 'z', outputPath: 'z.txt' });
          assert.match((await io.replies(1))[0].error.message, /ENOENT/, 'a folder that is gone is not taken for PasteShield\'s own');
        });
      });
    });
  });

  test('Pro rules need a verified license; a verified key is not re-checked on every call', async function () {
    var gumroad = gumroadFake.createFakeGumroad();
    await h.withFetch(gumroad.fetch, function () {
      return session(async function (io) {
        var args = { text: 'HOST=api.corp.example TCK-42', companyDomains: ['corp.example'], customPatterns: ['TICKET::TCK-\\d+'] };
        io.call(1, 'sanitize_snippet', args);
        io.call(2, 'sanitize_snippet', Object.assign({ licenseKey: KEYS.UNKNOWN }, args));
        io.call(3, 'sanitize_snippet', Object.assign({ licenseKey: KEYS.PRO }, args));
        io.call(4, 'sanitize_snippet', Object.assign({ licenseKey: KEYS.PRO }, args));
        var replies = (await io.replies(4)).map(toolPayload);
        assert.deepEqual(replies.map(function (r) { return [r.proActive, r.sanitizedText]; }), [
          [false, 'HOST=api.corp.example TCK-42'],
          [false, 'HOST=api.corp.example TCK-42'],
          [true, 'HOST=<COMPANY_DOMAIN_1> <TICKET_1>'],
          [true, 'HOST=<COMPANY_DOMAIN_1> <TICKET_1>']
        ]);
        var skipped = ['corp.example: needs PasteShield Pro', 'TICKET: needs PasteShield Pro'];
        assert.deepEqual(replies.map(function (r) { return r.rulesNotApplied; }), [skipped, skipped, undefined, undefined], 'skipped rules are named (#215)');
      });
    });
    assert.deepEqual(gumroad.calls.map(function (c) { return [c.form.license_key, c.form.product_permalink]; }), [
      [KEYS.UNKNOWN, 'pasteshield-pro'],
      [KEYS.UNKNOWN, 'craftleaf-all-access'],
      [KEYS.PRO, 'pasteshield-pro']
    ]);
  });

  test('$PASTESHIELD_LICENSE unlocks Pro without a licenseKey argument', async function () {
    await h.withFetch(gumroadFake.createFakeGumroad().fetch, function () {
      return h.withEnv({ PASTESHIELD_LICENSE: KEYS.ALL_ACCESS }, function () {
        return session(async function (io) {
          io.call(1, 'sanitize_snippet', { text: 'db.acme.internal', companyDomains: ['acme.internal'] });
          var reply = toolPayload((await io.replies(1))[0]);
          assert.equal(reply.proActive, true);
          assert.equal(reply.sanitizedText, '<COMPANY_DOMAIN_1>');
        });
      });
    });
  });
});

test.describe('audit_workspace_secrets', function () {
  function workspace(label) {
    var dir = h.writeTree(fs.mkdtempSync(path.join(SCRATCH, label + '-')), {
      'app/.env': 'OPENAI_API_KEY=' + F.OPENAI_KEY + '\nOWNER=' + F.EMAIL + '\nHOST=10.1.2.3\n',
      'app/deploy.yaml': 'ingress: https://billing.corp.example/settle\nticket: FINOPS-4096\n',
      'node_modules/pkg/index.js': 'const k = "' + F.GITHUB_PAT + '";',
      '.git/config': 'url = ' + F.DB_URI,
      'logo.png': h.BINARY_HEAD + F.AWS_ACCESS_KEY
    });
    fs.writeFileSync(path.join(dir, 'big.log'), 'x'.repeat(2 * 1024 * 1024) + F.AWS_ACCESS_KEY);
    return dir;
  }

  test('reports masked credential findings and skips dependencies, VCS data, binaries and big files', async function () {
    var dir = workspace('audit');
    await session(async function (io) {
      io.call(1, 'audit_workspace_secrets', { targetPath: dir });
      var reply = (await io.replies(1))[0];
      var audit = toolPayload(reply);
      assert.equal(audit.scannedFiles, 3);
      assert.equal(audit.proActive, false);
      assert.deepEqual(audit.findings, [{
        file: path.join('app', '.env'),
        category: 'OPENAI_KEY',
        severity: 'CRITICAL',
        maskedPreview: 'sk-p••••••••89',
        placeholder: '<OPENAI_KEY_1>'
      }]);
      assert.equal(audit.findingsCount, 1);
      assert.equal('proUpgradeNote' in audit, false, 'tool output carries no upgrade prompt (#86)');
      assert.doesNotMatch(reply.result.content[0].text, /gumroad|craftleaf-studio|upgrade/i);
      assert.ok(!reply.result.content[0].text.includes(F.OPENAI_KEY), 'raw secrets never leave the server');
    });
  });

  test('audits UTF-16 files and lists text files it cannot read (#220)', async function () {
    var dir = h.writeTree(fs.mkdtempSync(path.join(SCRATCH, 'audit-utf16-')), {
      'le.txt': Buffer.from('\ufeffkey ' + F.OPENAI_KEY, 'utf16le'), 'odd.env': h.BINARY_HEAD, 'logo.png': h.BINARY_HEAD
    });
    await session(async function (io) {
      io.call(1, 'audit_workspace_secrets', { targetPath: dir });
      io.call(2, 'audit_workspace_secrets', { targetPath: path.join(dir, 'odd.env') });
      var replies = await io.replies(2);
      assert.deepEqual(toolPayload(replies[0]).findings.map(function (f) { return f.file; }), ['le.txt']);
      assert.deepEqual(toolPayload(replies[0]).notRead, ['odd.env: not readable as text']);
      assert.deepEqual(toolPayload(replies[1]).notRead, ['odd.env: not readable as text']);
    });
  });

  test('never sends most of a short secret to the model (#21)', async function () {
    var pw = 'Tr0ub4' + 'dor9';
    var dir = h.writeTree(fs.mkdtempSync(path.join(SCRATCH, 'audit-short-')), { '.env': 'DB_PASSWORD=' + pw + '\n' });
    await session(async function (io) {
      io.call(1, 'audit_workspace_secrets', { targetPath: dir });
      var reply = (await io.replies(1))[0];
      assert.equal(toolPayload(reply).findings[0].maskedPreview, '••••••••');
      for (var i = 0; i + 5 <= pw.length; i++) {
        assert.ok(!reply.result.content[0].text.includes(pw.slice(i, i + 5)));
      }
    });
  });

  test('with a verified license also reports company domains and custom patterns', async function () {
    var dir = workspace('audit-pro');
    var gumroad = gumroadFake.createFakeGumroad();
    await h.withFetch(gumroad.fetch, function () {
      return session(async function (io) {
        io.call(1, 'audit_workspace_secrets', {
          targetPath: path.join(dir, 'app'),
          licenseKey: KEYS.PRO,
          companyDomains: ['corp.example'],
          customPatterns: ['CORP_TICKET::FINOPS-\\d{4}']
        });
        io.call(2, 'audit_workspace_secrets', { targetPath: path.join(dir, 'app'), companyDomains: 'not-a-list', customPatterns: 'nope' });
        var replies = (await io.replies(2)).map(toolPayload);
        assert.equal(replies[0].proActive, true);
        assert.deepEqual(replies[0].findings.map(function (f) { return [f.file, f.category]; }).sort(), [
          [path.join('.env'), 'OPENAI_KEY'],
          [path.join('deploy.yaml'), 'COMPANY_DOMAIN'],
          [path.join('deploy.yaml'), 'CORP_TICKET']
        ]);
        assert.equal(replies[1].proActive, true, 'the session license carries over to later audits');
        assert.deepEqual(replies[1].findings.map(function (f) { return f.category; }), ['OPENAI_KEY']);
        assert.equal('rulesNotApplied' in replies[0], false);
        io.call(3, 'audit_workspace_secrets', { targetPath: path.join(dir, 'app'), customPatterns: ['T::('] });
        io.call(4, 'sanitize_snippet', { text: 'x', customPatterns: ['T::('] });
        (await io.replies(4)).slice(2).map(toolPayload).forEach(function (reply) {
          assert.deepEqual(reply.rulesNotApplied, ['T: Unterminated group'], 'a broken rule is named (#207)');
        });
      });
    });
  });

  test('audits a single file, the working directory by default, and nothing for a missing path', async function () {
    var dir = workspace('audit-targets');
    await h.withEnv({ PASTESHIELD_WORKSPACE_ROOT: undefined }, function () {
      return h.withReplaced(process, 'cwd', function () { return path.join(dir, 'app'); }, function () {
        return session(async function (io) {
          io.call(1, 'audit_workspace_secrets', { targetPath: path.join(dir, 'app', '.env') });
          io.call(2, 'audit_workspace_secrets', {});
          io.call(3, 'audit_workspace_secrets', { targetPath: 'missing' });
          var replies = (await io.replies(3)).map(toolPayload);
          assert.deepEqual(replies[0].findings.map(function (f) { return f.file; }), ['.env']);
          assert.equal(replies[1].scannedFiles, 2);
          assert.equal(replies[2].scannedFiles, 0);
          assert.deepEqual(replies[2].findings, []);
        });
      });
    });
  });

  test('skips files it cannot read', async function () {
    var dir = workspace('audit-unreadable');
    var locked = path.join(dir, 'app', '.env');
    var realRead = fs.readFileSync;
    await h.withReplaced(fs, 'readFileSync', function (file) {
      if (file === locked) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return realRead.apply(fs, arguments);
    }, function () {
      return session(async function (io) {
        io.call(1, 'audit_workspace_secrets', { targetPath: dir });
        var audit = toolPayload((await io.replies(1))[0]);
        assert.equal(audit.scannedFiles, 3);
        assert.equal(audit.skipped, 1);
        assert.equal(audit.findingsCount, 0);
      });
    });
  });

  test('stays inside the workspace root: outside paths refused, symlinks out skipped, unreadable folders counted (#22)', async function () {
    var outside = h.writeTree(fs.mkdtempSync(path.join(SCRATCH, 'audit-outside-')), { '.env': 'GITHUB_TOKEN=' + F.GITHUB_PAT + '\n' });
    var root = workspace('audit-root');
    fs.symlinkSync(path.join(outside, '.env'), path.join(root, 'linked.txt'));
    fs.symlinkSync(outside, path.join(root, 'linked-dir'));
    fs.symlinkSync(path.join(root, 'gone.txt'), path.join(root, 'dangling.txt'));
    fs.symlinkSync(root, path.join(root, 'app', 'loop'));
    fs.symlinkSync(path.join(root, 'app'), path.join(root, 'app-link'));
    fs.mkdirSync(path.join(root, 'locked'));
    fs.writeFileSync(path.join(root, 'locked', 'k.env'), 'OPENAI_API_KEY=' + F.OPENAI_KEY);
    require('node:child_process').execFileSync('mkfifo', [path.join(root, 'pipe')]);
    var realReaddir = fs.readdirSync;
    await h.withEnv({ PASTESHIELD_WORKSPACE_ROOT: root }, function () {
      return h.withReplaced(fs, 'readdirSync', function (dir) {
        if (path.basename(dir) === 'locked') throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        return realReaddir.apply(fs, arguments);
      }, function () {
        return session(async function (io) {
          io.call(1, 'audit_workspace_secrets', { targetPath: '..' });
          io.call(2, 'audit_workspace_secrets', { targetPath: outside });
          io.call(3, 'audit_workspace_secrets', { targetPath: 'linked-dir' });
          io.call(4, 'audit_workspace_secrets', {});
          io.call(5, 'audit_workspace_secrets', { targetPath: root });
          io.call(6, 'audit_workspace_secrets', { targetPath: 'app-link' });
          var replies = await io.replies(6);
          for (var i = 0; i < 3; i++) assert.match(replies[i].error.message, /refuses to read outside the workspace root/);
          var audit = toolPayload(replies[3]);
          assert.deepEqual(toolPayload(replies[4]), audit);
          assert.deepEqual(audit.findings.map(function (f) { return [f.file, f.category]; }), [[path.join('app', '.env'), 'OPENAI_KEY']]);
          assert.equal(audit.scannedFiles, 3, 'app/.env, app/deploy.yaml and logo.png, each once despite app/loop and app-link');
          assert.equal(audit.skipped, 4, 'linked.txt, linked-dir, dangling.txt and locked/');
          assert.deepEqual(toolPayload(replies[5]).findings.map(function (f) { return f.file; }), ['.env']);
          assert.ok(!/GITHUB|ghp_/.test(io.raw()), 'nothing found outside the root reaches the model');
        });
      });
    });
    await h.withEnv({ PASTESHIELD_WORKSPACE_ROOT: path.parse(SCRATCH).root }, async function () {
      await session(async function (io) {
        io.call(1, 'audit_workspace_secrets', {});
        assert.match((await io.replies(1))[0].error.message, /audit_workspace_secrets needs a workspace root/);
      });
    });
  });

  test('names what it left out: big files in a folder and everything past the file limit (#190)', async function () {
    var dir = fs.mkdtempSync(path.join(SCRATCH, 'many-'));
    for (var i = 0; i < 1005; i++) fs.writeFileSync(path.join(dir, 'f' + i + '.txt'), 'x');
    var logs = path.join(dir, 'a-logs');
    fs.mkdirSync(logs);
    for (var j = 0; j < 52; j++) {
      fs.writeFileSync(path.join(logs, j + '.log'), '');
      fs.truncateSync(path.join(logs, j + '.log'), 2 * 1024 * 1024 + 1);
    }
    fs.writeFileSync(path.join(dir, 'a-big.env'), '#'.repeat(2 * 1024 * 1024) + '\nDB_PASSWORD=' + 'Tr0ub4dor-Horse88' + '\n');
    await session(async function (io) {
      io.call(1, 'audit_workspace_secrets', { targetPath: dir });
      io.call(2, 'audit_workspace_secrets', { targetPath: logs });
      io.call(3, 'audit_workspace_secrets', { targetPath: path.join(dir, 'a-big.env') });
      var replies = (await io.replies(3)).map(toolPayload);
      assert.equal(replies[0].scannedFiles, 1000);
      assert.equal(replies[0].notRead[0], 'a-big.env: over 2 MB');
      assert.equal(replies[0].notRead.pop(), '+4 more');
      assert.equal(replies[1].notRead.length, 51);
      assert.equal(replies[1].notRead.pop(), '+2 more');
      assert.deepEqual([replies[2].findingsCount, replies[2].notRead], [1, []], 'a named file is read whatever its size');
    });
  });
});

test('the stdio entry point (Docker / Smithery: node bin/pasteshield-mcp.js) serves requests until stdin closes', function () {
  var res = h.runNode([h.MCP_PATH], {
    input: [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'sanitize_snippet', arguments: { text: 'k=' + F.OPENAI_KEY } } }
    ].map(function (m) { return JSON.stringify(m); }).join('\n') + '\n'
  });
  assert.equal(res.status, 0);
  var replies = parseMessages(res.stdout);
  assert.equal(replies[0].result.serverInfo.name, 'pasteshield-mcp');
  assert.match(toolPayload(replies[1]).sanitizedText, /^k=<OPENAI_KEY_\d{6}>$/);
});

test('text masked before a server restart never gets the value of a later secret (#218)', function () {
  function serve(calls) {
    var res = h.runNode([h.MCP_PATH], {
      input: calls.map(function (c, i) {
        return JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name: c[0], arguments: c[1] } });
      }).join('\n') + '\n'
    });
    return parseMessages(res.stdout).map(toolPayload);
  }
  var old = serve([['sanitize_snippet', { text: 'DB_PASSWORD=Winter2026pwX' }]])[0].sanitizedText;
  var token = /^DB_PASSWORD=(<ENV_SECRET_\d+>)$/.exec(old)[1];
  var restored = serve([
    ['sanitize_snippet', { text: 'API_PASSWORD=Other9xKqZw7' }],
    ['restore_snippet', { text: old, outputPath: 'restart.env' }]
  ])[1];
  assert.equal(restored.restoredCount, 0);
  assert.deepEqual(restored.unresolvedPlaceholders, [token]);
  assert.equal(fs.readFileSync(path.join(SCRATCH, 'restart.env'), 'utf8'), old);
});
