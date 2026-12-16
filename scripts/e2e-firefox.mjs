#!/usr/bin/env node
/**
 * Firefox smoke test for the PasteShield browser extension (#65): installs the packed Firefox build in muted headless
 * Firefox through selenium-webdriver (geckodriver comes from Selenium Manager) and checks, on local fixtures served on
 * each chat site's real host name (network.dns.forceResolve sends every host to 127.0.0.1, so nothing leaves the
 * machine), that a paste is masked, a reply shows the real value without the page holding it, the page's Copy button
 * copies the real value (#79) and "Paste original" puts the values back. The paste is a page-made ClipboardEvent: it runs the same listener as a real Cmd/Ctrl+V.
 *
 * Firefox: FIREFOX_BIN, else the newest under ~/.cache/redacstep-firefox (npx @puppeteer/browsers install firefox@stable
 * --path ~/.cache/redacstep-firefox). Run it through the shared heavy lock: ~/.cache/oog-wt/heavy.sh npm run e2e:firefox
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { Browser, Builder } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';
import { build, GECKO_ID } from './pack-browser.mjs';

const SECRET = 'sk-proj-' + 'Ab3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3';
const ENV = `OPENAI_API_KEY=${SECRET}\nDEBUG=true\n`;
const HOSTS = ['chatgpt.com', 'chat.openai.com', 'claude.ai', 'gemini.google.com', 'copilot.microsoft.com', 'www.perplexity.ai',
  'chat.deepseek.com', 'grok.com', 'chat.mistral.ai'];
const EDITORS = {
  'chatgpt.com': ['<div id="prompt-textarea" class="ProseMirror" contenteditable="true" data-editor></div>', true],
  'chat.openai.com': ['<textarea id="prompt" aria-label="Message" data-editor></textarea>', false],
  'claude.ai': ['<div class="ProseMirror" contenteditable="true" aria-label="Write your prompt" data-editor></div>', true],
  'gemini.google.com': ['<rich-textarea><div class="ql-editor" contenteditable="true" role="textbox" data-editor></div></rich-textarea>', false],
  'copilot.microsoft.com': ['<textarea id="userInput" aria-label="Message Copilot" data-editor></textarea>', false],
  'www.perplexity.ai': ['<div id="ask-input" contenteditable="true" data-lexical-editor="true" role="textbox" data-editor></div>', true],
  'chat.deepseek.com': ['<textarea id="chat-input" aria-label="Message DeepSeek" data-editor></textarea>', false],
  'grok.com': ['<div class="tiptap ProseMirror" contenteditable="true" data-editor></div>', true],
  'chat.mistral.ai': ['<div class="ProseMirror" contenteditable="true" data-editor></div>', true]
};

function fixture(host) {
  const [editor, selfHandled] = EDITORS[host];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${host} fixture</title></head>
<body><div id="replies"></div><button id="copy-reply" type="button">Copy</button>${editor}<script>
  const ed = document.querySelector('[data-editor]');
  // the chat's own Copy button (#79); the page records what PasteShield tells it
  window.copyAnswers = [];
  window.addEventListener('pasteshield:copied', (e) => window.copyAnswers.push(String(e.detail)));
  document.querySelector('#copy-reply').addEventListener('click', () => {
    window.copyResult = navigator.clipboard.writeText(document.querySelector('#reply').textContent).then(() => 'ok', (e) => 'error ' + e.message);
  });
  ${selfHandled ? `ed.addEventListener('paste', (e) => {
    e.preventDefault();
    for (const line of e.clipboardData.getData('text/plain').split('\\n')) { const p = document.createElement('p'); p.textContent = line; ed.appendChild(p); }
  });` : ''}
</script></body></html>`;
}

function firefoxBinary() {
  if (process.env.FIREFOX_BIN) return process.env.FIREFOX_BIN;
  const base = path.join(os.homedir(), '.cache', 'redacstep-firefox', 'firefox');
  const builds = fs.existsSync(base) ? fs.readdirSync(base).sort() : [];
  if (!builds.length) throw new Error('No Firefox: npx @puppeteer/browsers install firefox@stable --path ~/.cache/redacstep-firefox, or set FIREFOX_BIN.');
  return path.join(base, builds[builds.length - 1], 'Firefox.app', 'Contents', 'MacOS', 'firefox');
}

const { results } = build();
const ff = results.find((r) => r.target === 'firefox');
assert.deepEqual(ff.problems, []);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pasteshield-ff-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=chatgpt.com',
  '-addext', `subjectAltName=${HOSTS.map((h) => `DNS:${h}`).join(',')}`,
  '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem')], { stdio: 'ignore' });
const server = https.createServer({ key: fs.readFileSync(path.join(tmp, 'key.pem')), cert: fs.readFileSync(path.join(tmp, 'cert.pem')) },
  (req, res) => {
    const host = String(req.headers.host).split(':')[0];
    if (EDITORS[host] && req.url === '/') res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(fixture(host));
    else res.writeHead(404).end();
  });
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const options = new firefox.Options()
  .setBinary(firefoxBinary())
  .addArguments('-headless')
  .setAcceptInsecureCerts(true)
  .setPreference('media.volume_scale', '0.0')
  .setPreference('network.dns.forceResolve', '127.0.0.1')
  // lets the check read the clipboard back without Firefox's paste prompt
  .setPreference('dom.events.testing.asyncClipboard', true);
const driver = await new Builder().forBrowser(Browser.FIREFOX).setFirefoxOptions(options).build();
const run = (body, ...args) => driver.executeScript(body, ...args);
try {
  const version = (await driver.getCapabilities()).getBrowserVersion();
  const id = await driver.installAddon(ff.zip, true);
  assert.equal(id, GECKO_ID);
  // the settings page opens in the current tab on install; navigating before it lands races into a privileged context
  await driver.wait(async () => /^moz-extension:\/\/[^/]+\/options\.html$/.test(await driver.getCurrentUrl()), 10000, 'settings page did not open on install');
  console.log(`✓ Firefox ${version}: the packed build installs as ${id} and opens its settings`);
  for (const host of HOSTS) {
    await driver.get(`https://${host}:${port}/`);
    await driver.sleep(800);
    const paste = `const ed = document.querySelector('[data-editor]'); ed.focus();
      // Gecko builds a script-made paste event's data from dataType / data, never from clipboardData
      const ev = new ClipboardEvent('paste', { dataType: 'text/plain', data: arguments[0], bubbles: true, cancelable: true });
      ed.dispatchEvent(ev);`;
    await run(paste, ENV);
    await driver.sleep(300);
    const text = () => run(`const ed = document.querySelector('[data-editor]'); return ed.tagName === 'TEXTAREA' ? ed.value : ed.textContent;`);
    const masked = await text();
    assert.ok(masked.includes('<OPENAI_KEY_1>') && !masked.includes(SECRET), `${host}: masked on paste: ${JSON.stringify(masked)}`);
    assert.ok(masked.includes('DEBUG=true'), `${host}: the rest arrives`);
    const notice = await run(`const n = document.querySelector('pasteshield-notice'); return n && n.shadowRoot.querySelector('[role=status]').textContent;`);
    assert.match(notice, /PasteShield masked 1 secret/);

    await run(`const p = document.createElement('p'); p.id = 'reply'; p.textContent = 'Rotate <OPENAI_KEY_1> now'; document.querySelector('#replies').appendChild(p);
      const q = document.createElement('p'); q.id = 'plain'; q.textContent = '<OPENAI_KEY_X>'; q.style.display = 'inline'; document.body.appendChild(q);`);
    await driver.sleep(800);
    // the value is drawn by the extension's overlay over the placeholder and, being longer, past its end
    const shown = await run(`const t = document.querySelector('#reply').firstChild; const r = document.createRange();
      const at = t.nodeValue.indexOf('<'); r.setStart(t, at); r.setEnd(t, at + 14); const b = r.getClientRects()[0];
      const hit = (x) => document.elementFromPoint(x, b.top + b.height / 2).tagName;
      const o = document.querySelector('pasteshield-overlay');
      return { mid: hit(b.left + b.width / 2), past: hit(b.right + b.width * 0.6), plain: document.querySelector('#plain').textContent,
        open: !o || o.shadowRoot !== null, html: document.documentElement.outerHTML.includes(arguments[0]), text: document.body.innerText.includes(arguments[0]),
        reply: document.querySelector('#reply').innerHTML };`, SECRET);
    assert.equal(shown.mid, 'PASTESHIELD-OVERLAY', `${host}: the reply's placeholder is revealed`);
    assert.equal(shown.past, 'PASTESHIELD-OVERLAY', `${host}: the real value is drawn`);
    assert.equal(shown.reply, 'Rotate &lt;OPENAI_KEY_1&gt; now', `${host}: the page's nodes are untouched`);
    assert.equal(shown.open || shown.html || shown.text, false, `${host}: the page never holds the real value`);

    // a real click on the page's Copy button: the clipboard gets the real value, the page only an answer (#79)
    await driver.findElement({ css: '#copy-reply' }).click();
    await driver.sleep(300);
    const copy = await run(`return Promise.resolve(window.copyResult).then((r) => navigator.clipboard.readText().then((t) => ({ r, t, answers: window.copyAnswers })));`);
    assert.equal(copy.r, 'ok', `${host}: the page's copy resolves`);
    assert.equal(copy.t, `Rotate ${SECRET} now`, `${host}: the Copy button gives the real value`);
    assert.ok(copy.answers.length === 1 && !copy.answers[0].includes(SECRET), `${host}: the page only learns that PasteShield copied`);

    await run(`document.querySelector('pasteshield-notice').shadowRoot.querySelector('button.primary').click();`);
    await driver.sleep(300);
    const original = await text();
    assert.ok(original.includes(SECRET) && !original.includes('<OPENAI_KEY_1>'), `${host}: Paste original restores: ${JSON.stringify(original)}`);
    console.log(`✓ ${host}: masked on paste, revealed locally, Copy gives real values, Paste original restores`);
  }
  console.log('✓ Firefox e2e passed');
} finally {
  await driver.quit();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
