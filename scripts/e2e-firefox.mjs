#!/usr/bin/env node
/**
 * Firefox smoke test for the PasteShield browser extension (#65): installs the packed Firefox build in muted headless
 * Firefox through selenium-webdriver (geckodriver comes from Selenium Manager) and checks, on local fixtures served on
 * each chat site's real host name (network.dns.forceResolve sends every host to 127.0.0.1, so nothing leaves the
 * machine), that a paste is masked, a reply shows the real value without the page holding it, the page's Copy button
 * copies the real value (#79), "Paste original" puts the values back and picked, dropped or pasted .env files reach the page masked (#80, #85). The paste is a page-made ClipboardEvent: it runs the same listener as a real Cmd/Ctrl+V.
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
import { Browser, Builder, Key } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';
import { build, GECKO_ID } from './pack-browser.mjs';

const SECRET = 'sk-proj-' + 'Ab3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3';
const ENV = `OPENAI_API_KEY=${SECRET}\nDEBUG=true\n`;
const HOSTS = ['chatgpt.com', 'chat.openai.com', 'claude.ai', 'gemini.google.com', 'copilot.microsoft.com', 'copilot.com', 'www.perplexity.ai',
  'chat.deepseek.com', 'grok.com', 'chat.mistral.ai'];
const EDITORS = {
  'chatgpt.com': ['<div id="prompt-textarea" class="ProseMirror" contenteditable="true" data-editor></div>', true],
  'chat.openai.com': ['<textarea id="prompt" aria-label="Message" data-editor></textarea>', false],
  'claude.ai': ['<div class="ProseMirror" contenteditable="true" aria-label="Write your prompt" data-editor></div>', true],
  'gemini.google.com': ['<rich-textarea><div class="ql-editor" contenteditable="true" role="textbox" data-editor></div></rich-textarea>', false],
  'copilot.microsoft.com': ['<textarea id="userInput" aria-label="Message Copilot" data-editor></textarea>', false],
  'copilot.com': ['<textarea id="userInput" aria-label="Message Copilot" data-editor></textarea>', false],
  'www.perplexity.ai': ['<div id="ask-input" contenteditable="true" data-lexical-editor="true" role="textbox" data-editor></div>', true],
  'chat.deepseek.com': ['<textarea id="chat-input" aria-label="Message DeepSeek" data-editor></textarea>', false],
  'grok.com': ['<div class="tiptap ProseMirror" contenteditable="true" data-editor></div>', true],
  'chat.mistral.ai': ['<div class="ProseMirror" contenteditable="true" data-editor></div>', true],
  // Pro: an AI site the user adds (#89)
  'ai.example.test': ['<textarea id="msg" aria-label="Message" data-editor></textarea>', false]
};

function fixture(host) {
  const [editor, selfHandled] = EDITORS[host];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${host} fixture</title></head>
<body><div id="replies"></div><button id="copy-reply" type="button">Copy</button><input id="attach" type="file" multiple><div id="dropzone">Drop files</div>${editor}<script>
  const ed = document.querySelector('[data-editor]');
  // an uploader that reads what its file input and drop zone get (#80)
  window.attached = [];
  const keep = (files) => Promise.all([...files].map((f) => f.text().then((t) => ({ name: f.name, type: f.type, text: t }))))
    .then((list) => window.attached.push(list));
  document.querySelector('#attach').addEventListener('change', (e) => keep(e.target.files));
  const zone = document.querySelector('#dropzone');
  zone.addEventListener('dragover', (e) => e.preventDefault());
  zone.addEventListener('drop', (e) => { e.preventDefault(); keep(e.dataTransfer.files); });
  document.addEventListener('paste', (e) => { if (e.clipboardData.files.length) { e.preventDefault(); keep(e.clipboardData.files); } });
  ed.addEventListener('drop', (e) => { e.preventDefault(); window.droppedText = e.dataTransfer.getData('text/plain'); });
  // the chat's own Copy button (#79); the page records what PasteShield tells it
  window.copyAnswers = [];
  window.addEventListener('pasteshield:copied', (e) => window.copyAnswers.push(String(e.detail)));
  document.querySelector('#copy-reply').addEventListener('click', () => {
    window.copyResult = navigator.clipboard.writeText(document.querySelector('#reply').textContent).then(() => 'ok', (e) => 'error ' + e.message);
  });
  // the chat sends on Enter; Shift+Enter is a new line (#95)
  window.sent = [];
  ed.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault(); window.sent.push(ed.tagName === 'TEXTAREA' ? ed.value : ed.innerText);
    if (ed.tagName === 'TEXTAREA') ed.value = ''; else ed.textContent = '';
  });
  ${selfHandled ? `ed.addEventListener('paste', (e) => {
    e.preventDefault();
    // like ProseMirror and Lexical, a paste replaces the selection
    const sel = getSelection(); if (sel.rangeCount && !sel.isCollapsed) sel.deleteFromDocument();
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
// #89: a headless run cannot answer the browser's prompts, so the copy installed here also holds access to the test AI site
// and the licence-check consent. Gumroad resolves to this machine (unreachable),
// so the add and the paste take the fail-open path (#68) and no key leaves the machine.
const extDir = path.join(tmp, 'ext');
fs.cpSync(ff.dir, extDir, { recursive: true });
const testManifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
testManifest.host_permissions.push('https://ai.example.test/*');
testManifest.browser_specific_settings.gecko.data_collection_permissions.required = ['authenticationInfo'];
fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify(testManifest, null, 2));
// WebDriver cannot script moz-extension:// pages, so the test copy's worker saves a key and the site the way the settings
// page does (the add flow itself is covered by the Chromium e2e) and registers it with the shipped PasteShieldSites.sync
fs.appendFileSync(path.join(extDir, 'background.js'), `
browser.storage.local.set({ licenseKey: 'TESTKEY-1234-ABCD-5678', customSites: ['https://ai.example.test/*'] })
  .then(() => PasteShieldSites.syncStored(browser));
`);
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=chatgpt.com',
  '-addext', `subjectAltName=${Object.keys(EDITORS).map((h) => `DNS:${h}`).join(',')}`,
  '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem')], { stdio: 'ignore' });
fs.writeFileSync(path.join(tmp, '.env'), ENV);
fs.writeFileSync(path.join(tmp, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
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
  const id = await driver.installAddon(extDir, true);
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
    assert.ok(masked.match(/<OPENAI_KEY_\d{6}>/) && !masked.includes(SECRET), `${host}: masked on paste: ${JSON.stringify(masked)}`);
    const [token] = masked.match(/<OPENAI_KEY_\d{6}>/);
    assert.ok(masked.includes('DEBUG=true'), `${host}: the rest arrives`);
    const notice = await run(`const n = document.querySelector('pasteshield-notice'); return n && n.shadowRoot.querySelector('[role=status]').textContent;`);
    assert.match(notice, /PasteShield masked 1 secret/);

    await run(`const p = document.createElement('p'); p.id = 'reply'; p.textContent = 'Rotate ' + arguments[0] + ' now'; document.querySelector('#replies').appendChild(p);
      const q = document.createElement('p'); q.id = 'plain'; q.textContent = '<OPENAI_KEY_X>'; q.style.display = 'inline'; document.body.appendChild(q);`, token);
    await driver.sleep(800);
    // the value is drawn by the extension's overlay over the placeholder and, being longer, past its end
    const shown = await run(`const t = document.querySelector('#reply').firstChild; const r = document.createRange();
      const at = t.nodeValue.indexOf('<'); r.setStart(t, at); r.setEnd(t, t.nodeValue.indexOf('>') + 1); const b = r.getClientRects()[0];
      const hit = (x) => document.elementFromPoint(x, b.top + b.height / 2).tagName;
      const o = document.querySelector('pasteshield-overlay');
      return { mid: hit(b.left + b.width / 2), past: hit(b.right + b.width * 0.6), plain: document.querySelector('#plain').textContent,
        open: !o || o.shadowRoot !== null, html: document.documentElement.outerHTML.includes(arguments[0]), text: document.body.innerText.includes(arguments[0]),
        reply: document.querySelector('#reply').innerHTML };`, SECRET);
    assert.equal(shown.mid, 'PASTESHIELD-OVERLAY', `${host}: the reply's placeholder is revealed`);
    assert.equal(shown.past, 'PASTESHIELD-OVERLAY', `${host}: the real value is drawn`);
    assert.equal(shown.reply, `Rotate &lt;${token.slice(1, -1)}&gt; now`, `${host}: the page's nodes are untouched`);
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
    assert.ok(original.includes(SECRET) && !original.match(/<OPENAI_KEY_\d{6}>/), `${host}: Paste original restores: ${JSON.stringify(original)}`);
    // Paste original is the user's choice: the next send goes out as it is (#103)
    await driver.findElement({ css: '[data-editor]' }).sendKeys(Key.ENTER);
    await driver.sleep(200);
    const keptSend = await run('return window.sent.splice(0);');
    assert.ok(keptSend.length === 1 && keptSend[0].includes(SECRET), `${host}: Enter after Paste original sends the original: ${JSON.stringify(keptSend)}`);

    // a picked .env (geckodriver sets the input's files like the file chooser) and a dropped one reach the page masked (#80)
    await driver.findElement({ css: '#attach' }).sendKeys([path.join(tmp, '.env'), path.join(tmp, 'shot.png')].join('\n'));
    const attached = (n) => driver.wait(async () => (await run('return window.attached.length;')) >= n, 5000, `${host}: ${n} uploads`)
      .then(() => run('return window.attached[arguments[0] - 1];', n));
    let got = await attached(1);
    assert.deepEqual(got.map((f) => f.name), ['.env', 'shot.png'], `${host}: the page gets both files`);
    assert.ok(got[0].text.match(/<OPENAI_KEY_\d{6}>/) && !got[0].text.includes(SECRET), `${host}: the picked .env is masked`);
    assert.equal(got[1].type, 'image/png', `${host}: the image goes as it is`);
    // the live region gets its text a moment after it appears
    await driver.wait(async () => /in \.env/.test(await run(`return document.querySelector('pasteshield-notice').shadowRoot.querySelector('[role=status]').textContent;`)),
      3000, `${host}: the notice names the file`);
    await run(`document.querySelector('pasteshield-notice').shadowRoot.querySelector('button.primary').click();`);
    got = await attached(2);
    assert.ok(got[0].text.includes(SECRET), `${host}: Attach original gives the file picked`);
    await run(`const data = new DataTransfer(); data.items.add(new File([new Uint8Array(arguments[0])], 'app.env', { type: 'text/plain' }));
      document.querySelector('#dropzone').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));`, [...Buffer.from('\ufeff' + ENV, 'utf16le')]);
    got = await attached(3);
    assert.ok(got[0].name === 'app.env' && got[0].text.match(/<OPENAI_KEY_\d{6}>/) && !got[0].text.includes(SECRET), `${host}: a dropped UTF-16 file is masked (#220)`);
    await run(`const data = new DataTransfer(); data.setData('text/plain', arguments[0]);
      document.querySelector('[data-editor]').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));`, ENV);
    const droppedText = await run('return window.droppedText;');
    assert.ok(droppedText.match(/<OPENAI_KEY_\d{6}>/) && !droppedText.includes(SECRET), `${host}: dropped text reaches the editor masked: ${JSON.stringify(droppedText)}`);
    // a pasted file (#85): Gecko builds a script-made paste from dataType / data, so the page adds the file to the event's own transfer
    await run(`const ev = new ClipboardEvent('paste', { dataType: 'text/plain', data: 'id_rsa', bubbles: true, cancelable: true });
      ev.clipboardData.items.add(new File([arguments[0]], 'id_rsa', { type: '' }));
      document.querySelector('[data-editor]').dispatchEvent(ev);`, ENV);
    got = await attached(4);
    assert.ok(got[0].name === 'id_rsa' && got[0].text.match(/<OPENAI_KEY_\d{6}>/) && !got[0].text.includes(SECRET), `${host}: a pasted file is masked`);
    // a key typed by hand is masked when Enter sends it (#95): real key presses through WebDriver
    await run(`const ed = document.querySelector('[data-editor]'); if (ed.tagName === 'TEXTAREA') ed.value = ''; else ed.textContent = '';`);
    const box = await driver.findElement({ css: '[data-editor]' });
    await box.click();
    await box.sendKeys('my key ' + SECRET, Key.ENTER);
    assert.deepEqual(await run('return window.sent;'), [], `${host}: Enter with a typed key is stopped`);
    const typed = await text();
    assert.ok(/^my key <OPENAI_KEY_\d{6}>\s*$/.test(typed), `${host}: the composer holds the masked text only: ${JSON.stringify(typed)}`);
    await box.sendKeys(Key.ENTER);
    const sent = await run('return window.sent;');
    assert.ok(sent.length === 1 && sent[0].match(/<OPENAI_KEY_\d{6}>/) && !sent[0].includes(SECRET), `${host}: the next Enter sends the masked text`);
    console.log(`✓ ${host}: masked on paste, revealed locally, Copy gives real values, Paste original restores, files (picked, dropped, pasted) and dropped text masked, typed key masked at send`);
  }

  // Pro (#89): the AI site the user added gets both scripts (the page-world one too) and a paste there is masked
  await driver.get(`https://ai.example.test:${port}/`);
  await driver.sleep(800);
  await run(`const ed = document.querySelector('[data-editor]'); ed.focus();
    ed.dispatchEvent(new ClipboardEvent('paste', { dataType: 'text/plain', data: arguments[0], bubbles: true, cancelable: true }));`, ENV);
  await driver.wait(async () => (await run('return document.querySelector("[data-editor]").value;')).match(/<OPENAI_KEY_\d{6}>/), 8000, 'own site: paste not masked');
  assert.ok(!(await run('return document.querySelector("[data-editor]").value;')).includes(SECRET), 'own site: the key never reaches the input');
  assert.equal(await run('return /\\[native code\\]/.test(String(Clipboard.prototype.writeText));'), false, 'own site: the page-world copy script runs');
  console.log('✓ Pro own AI site: registered (isolated + page world), paste masked there');
  console.log('✓ Firefox e2e passed');
} finally {
  await driver.quit();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
