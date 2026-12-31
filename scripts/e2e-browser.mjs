#!/usr/bin/env node
/**
 * Real-extension e2e for the PasteShield browser extension (#65).
 * Loads dist/browser/chromium unpacked in muted headless Chromium (--headless=new, --mute-audio), serves local
 * fixtures of each supported chat page on its real URL (Playwright routes; every DNS lookup is blocked, so no
 * request leaves the machine) and pastes a sample .env into each chat input like a user (clipboard + Ctrl/Cmd+V).
 * Files (#80): a generic input and drop zone on every host, and the ChatGPT, Gemini and Perplexity uploaders as probed
 * on the live sites, fed through the browser's file chooser and a trusted desktop drop of a real file (CDP).
 *
 *   node scripts/e2e-browser.mjs      (run through ~/.cache/oog-wt/heavy.sh on the studio Mac)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { build } from './pack-browser.mjs';

const SECRET = 'sk-proj-' + 'Ab3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3';
const DB = 'postgres://admin:' + 'S3cretPassw0rd' + '@db.internal.example:5432/app';
const ENV = `OPENAI_API_KEY=${SECRET}\nDATABASE_URL=${DB}\nDEBUG=true\n`;
// public test card numbers and SSNs in CSV fields (#96)
const CSV = 'name,card,exp,cvc,ssn\nJane Doe,4111111111111111,12/26,123,123-45-6789\nJohn Roe,5555555555554444,01/27,456,219-09-9999\n';
// placeholder numbers start at a random six digits on each page load (#175)
const namesOf = (text, category) => new Set(text.match(new RegExp(`<${category}_\\d{6}>`, 'g')));
const keyIn = (text) => [...namesOf(text, 'OPENAI_KEY')][0];
const csvMasked = (text) => namesOf(text, 'CARD_NUMBER').size === 2 && namesOf(text, 'SSN').size === 2 && !/4111111111111111|5555555555554444|123-45-6789/.test(text);

const editorScript = (selfHandled) => `
  const editor = document.querySelector('[data-editor]');
  ${selfHandled ? `editor.addEventListener('paste', (e) => {
    e.preventDefault();
    // like ProseMirror and Lexical, a paste replaces the selection
    const sel = getSelection(); if (sel.rangeCount && !sel.isCollapsed) sel.deleteFromDocument();
    const text = e.clipboardData.getData('text/plain');
    for (const line of text.split('\\n')) { const p = document.createElement('p'); p.textContent = line; editor.appendChild(p); }
  });` : ''}
  // the chat sends on Enter (Shift+Enter is a new line) and on its Send button (#95)
  window.sent = [];
  const send = () => {
    window.sent.push(editor.tagName === 'TEXTAREA' ? editor.value : editor.innerText);
    if (editor.tagName === 'TEXTAREA') editor.value = ''; else editor.textContent = '';
  };
  editor.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  document.querySelector('#send').addEventListener('click', send);
  window.addReply = (text) => {
    const div = document.createElement('div'); div.className = 'reply'; document.querySelector('#replies').appendChild(div);
    // streamed in pieces, like a chat reply
    let i = 0; const step = () => { div.textContent = text.slice(0, i += 7); if (i < text.length) setTimeout(step, 20); }; step();
  };
  // like React: keeps its own text node and later removes it (#69), and a highlighter that splits the placeholder (#66)
  window.addOwnedReply = (token) => {
    const p = document.createElement('p'); p.className = 'owned'; const t = document.createTextNode('Rotate ' + token + ' today.');
    p.appendChild(t); document.querySelector('#replies').appendChild(p);
    window.finishOwnedReply = () => { p.removeChild(t); const b = document.createElement('strong'); b.textContent = 'Done.'; p.appendChild(b); };
    const pre = document.createElement('pre'); pre.className = 'split';
    pre.innerHTML = 'export KEY=<span class="token operator">&lt;</span>OPENAI_KEY_<span>' + token.match(/[0-9]+/)[0] + '&gt;</span>';
    document.querySelector('#replies').appendChild(pre);
  };
  // the chat's own Copy button writes through navigator.clipboard (#79); the page records what it learns back
  window.copyAnswers = [];
  window.addEventListener('pasteshield:copied', (e) => window.copyAnswers.push(String(e.detail)));
  document.querySelector('#copy-reply').addEventListener('click', () => {
    window.copyResult = navigator.clipboard.writeText(document.querySelector('.reply').textContent).then(() => 'ok', (e) => 'error ' + e.message);
  });
  // an uploader like the chats' own: a file input and a drop zone that read what they get (#80)
  window.attached = [];
  const keep = (files) => Promise.all([...files].map((f) => f.text().then((t) => ({ name: f.name, type: f.type, rel: f.webkitRelativePath, text: t.slice(0, 100000) }))))
    .then((list) => window.attached.push(list));
  document.querySelector('#attach').addEventListener('change', (e) => keep(e.target.files));
  document.querySelector('#dir').addEventListener('change', (e) => keep(e.target.files));
  const zone = document.querySelector('#dropzone');
  zone.addEventListener('dragover', (e) => e.preventDefault());
  zone.addEventListener('drop', (e) => { e.preventDefault(); keep(e.dataTransfer.files); });
  // chats attach a file pasted from Finder or Explorer (#85)
  document.addEventListener('paste', (e) => { if (e.clipboardData.files.length) { e.preventDefault(); keep(e.clipboardData.files); } });
  // the centre of the first placeholder in \`sel\`: what is drawn there
  window.drawnAt = (sel) => {
    const el = document.querySelector(sel); const { 0: token, index: at } = el.textContent.match(/<OPENAI_KEY_[0-9]+>/);
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const r = document.createRange(); let pos = 0;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const len = n.nodeValue.length;
      if (pos <= at && at < pos + len) r.setStart(n, at - pos);
      if (pos < at + token.length && at + token.length <= pos + len) r.setEnd(n, at + token.length - pos);
      pos += len;
    }
    const b = r.getClientRects()[0];
    return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2).tagName;
  };`;

// The hosts' own uploaders as probed on the live sites (2026-12-16, #80): every file input is in the page and hidden,
// opened by the host's button; the page reads what it gets in its own listeners. hostKeep records it.
const hostKeep = `window.hostFiles = [];
  const hostKeep = (how, files) => Promise.all([...files].map((f) => f.text().then((t) => ({ name: f.name, type: f.type, text: t }))))
    .then((list) => window.hostFiles.push({ how, list }));
  const hostInput = document.querySelector('#host-file');
  document.querySelector('#host-attach').addEventListener('click', () => hostInput.click());`;
const UPLOADERS = {
  // ChatGPT: React reads e.target.files in one change listener on #web-mobile-root; a document listener takes drops
  chatgpt: [`<div id="web-mobile-root"><form data-mobile-composer><button id="host-attach" type="button" aria-label="Add photos and files">+</button>
    <input id="host-file" type="file" multiple style="display:none"><div id="host-drop">Ask anything</div></form></div>`, `${hostKeep}
    document.querySelector('#web-mobile-root').addEventListener('change', (e) => { if (e.target.type === 'file') hostKeep('pick', e.target.files); });
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); hostKeep('drop', e.dataTransfer.files); });`],
  // Gemini (Angular): a change listener on the input itself; one document capture listener hands a drop to its component
  gemini: [`<chat-app><button id="host-attach" type="button" aria-label="Upload files">+</button><input id="host-file" type="file" multiple hidden>
    <div id="host-drop">Enter a prompt</div></chat-app>`, `${hostKeep}
    hostInput.addEventListener('change', () => hostKeep('pick', hostInput.files));
    document.querySelector('chat-app').onHostDrop = (e) => { e.preventDefault(); hostKeep('drop', e.dataTransfer.files); };
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => { for (let el = e.target; el; el = el.parentElement) if (el.onHostDrop) return el.onHostDrop(e); }, true);`],
  // Perplexity (React): change on #root; a document listener reads dataTransfer.items once per drop
  perplexity: [`<div id="root"><button id="host-attach" type="button" aria-label="Add files">+</button><input id="host-file" type="file" multiple hidden>
    <div id="host-drop">Ask anything</div></div>`, `${hostKeep}
    document.querySelector('#root').addEventListener('change', (e) => { if (e.target.type === 'file') hostKeep('pick', e.target.files); });
    const seen = new WeakSet();
    document.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    document.addEventListener('drop', (e) => {
      const t = e.dataTransfer; if (!t.types.includes('Files')) return; e.preventDefault();
      if (seen.has(e) || !t.items.length) return; seen.add(e);
      hostKeep('drop', [...t.items].filter((i) => i.kind === 'file').map((i) => i.getAsFile()));
    });`]
};

const page = (title, editorHtml, selfHandled, uploader) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
<body><main><div id="replies"></div><button id="copy-reply" type="button">Copy</button><input id="attach" type="file" multiple><input id="dir" type="file" webkitdirectory><div id="dropzone">Drop files</div>${editorHtml}<button id="send" type="button" aria-label="Send message">↑</button>${uploader ? UPLOADERS[uploader][0] : ''}</main><script>${editorScript(selfHandled)}${uploader ? UPLOADERS[uploader][1] : ''}</script></body></html>`;

const FIXTURES = {
  'https://chatgpt.com/': page('ChatGPT fixture', '<div id="prompt-textarea" class="ProseMirror" contenteditable="true" data-editor></div>', true, 'chatgpt'),
  'https://chat.openai.com/': page('ChatGPT legacy fixture', '<textarea id="prompt" aria-label="Message" data-editor></textarea>', false),
  'https://claude.ai/new': page('Claude fixture', '<div class="ProseMirror" contenteditable="true" aria-label="Write your prompt" data-editor></div>', true),
  'https://gemini.google.com/app': page('Gemini fixture', '<rich-textarea><div class="ql-editor" contenteditable="true" role="textbox" aria-label="Enter a prompt" data-editor></div></rich-textarea>', false, 'gemini'),
  'https://copilot.microsoft.com/': page('Copilot fixture', '<textarea id="userInput" placeholder="Message Copilot" aria-label="Message Copilot" data-editor></textarea>', false),
  // copilot.microsoft.com and bing.com/chat redirect here (#104)
  'https://copilot.com/': page('Copilot new host fixture', '<textarea id="userInput" placeholder="Message Copilot" aria-label="Message Copilot" data-editor></textarea>', false),
  // Perplexity's Send button is labelled Submit and is not a submit button (#105)
  'https://www.perplexity.ai/': page('Perplexity fixture', '<div id="ask-input" contenteditable="true" data-lexical-editor="true" role="textbox" aria-label="Ask anything" data-editor></div>', true, 'perplexity')
    .replace('aria-label="Send message"', 'aria-label="Submit" data-state="closed"'),
  'https://chat.deepseek.com/': page('DeepSeek fixture', '<textarea id="chat-input" placeholder="Message DeepSeek" aria-label="Message DeepSeek" data-editor></textarea>', false),
  'https://grok.com/': page('Grok fixture', '<div class="tiptap ProseMirror" contenteditable="true" aria-label="Ask Grok anything" data-editor></div>', true),
  'https://chat.mistral.ai/chat': page('Le Chat fixture', '<div class="ProseMirror" contenteditable="true" aria-label="Ask Le Chat" data-editor></div>', true)
};

// a ChatGPT-like layout (#97): 260 px sidebar, 768 px composer centred at the bottom, Send at its bottom right
const LAYOUT_URL = 'https://chatgpt.com/c/layout';
const LAYOUT = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>ChatGPT layout fixture</title><style>
body{margin:0;font:16px/1.5 system-ui,sans-serif}nav{position:fixed;left:0;top:0;bottom:0;width:260px;background:#f4f4f5}
main{position:fixed;left:260px;right:0;top:0;bottom:0}form{position:absolute;bottom:24px;left:50%;transform:translateX(-50%);
width:min(768px,calc(100% - 32px));box-sizing:border-box;border:1px solid #d4d4d8;border-radius:24px;padding:12px 56px 12px 16px}
#prompt-textarea{min-height:24px;max-height:200px;overflow:auto}#send{position:absolute;right:12px;bottom:12px;width:36px;height:36px}
@media (max-width:767px){nav{display:none}main{left:0}}</style></head>
<body><nav>History</nav><main><form><div id="prompt-textarea" class="ProseMirror" contenteditable="true" data-editor></div>
<button id="send" type="button" aria-label="Send message">↑</button></form></main></body></html>`;

// chat sites focus their composer on load, before the content script runs at document_end (#102)
const SELF_FOCUSED = {
  'https://chatgpt.com/c/autofocus': page('Autofocus fixture', '<textarea id="prompt" aria-label="Message" autofocus data-editor></textarea>', false),
  'https://chatgpt.com/c/focused': page('Script-focused fixture', '<div id="prompt-textarea" class="ProseMirror" contenteditable="true" data-editor></div>', true)
    .replace('</script>', 'editor.focus();</script>')
};

const editorText = (p) => p.evaluate(() => {
  const el = document.querySelector('[data-editor]');
  return el.tagName === 'TEXTAREA' ? el.value : el.innerText;
});

// An install opens the settings page and may take over a tab that is still blank: wait for it before opening one.
async function installPage(ctx, url) {
  const find = () => ctx.pages().find((p) => p.url() === url);
  for (let i = 0; i < 100 && !find(); i += 1) await new Promise((r) => setTimeout(r, 100));
  return find();
}

async function pasteFromClipboard(p, text) {
  await p.evaluate((t) => navigator.clipboard.writeText(t), text);
  await p.locator('[data-editor]').click();
  await p.keyboard.press('ControlOrMeta+V');
}

const { results } = build();
const chromiumBuild = results.find((r) => r.target === 'chromium');
assert.deepEqual(chromiumBuild.problems, []);
// Pro's own AI sites (#89): a headless run cannot click the browser's permission prompt, so the copy loaded here also
// holds access to one test site in its manifest; permissions.request then answers yes without a prompt. Everything else
// is the shipped package.
const OWN_SITE = 'https://ai.example.test/';
const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pasteshield-ext-'));
fs.cpSync(chromiumBuild.dir, extDir, { recursive: true });
const testManifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
testManifest.host_permissions.push(OWN_SITE + '*');
fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify(testManifest, null, 2));
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pasteshield-e2e-'));
const filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pasteshield-files-'));
fs.writeFileSync(path.join(filesDir, '.env'), ENV);
fs.writeFileSync(path.join(filesDir, 'deploy.env'), ENV);
fs.writeFileSync(path.join(filesDir, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
// secret files the browser gives no type (#84)
fs.writeFileSync(path.join(filesDir, 'credentials'), `[default]\nopenai_api_key = ${SECRET}\n`);
fs.writeFileSync(path.join(filesDir, 'id_rsa'), ENV);
fs.writeFileSync(path.join(filesDir, 'customers.csv'), CSV);
fs.mkdirSync(path.join(filesDir, 'proj'));
fs.writeFileSync(path.join(filesDir, 'proj', '.env'), ENV);
fs.writeFileSync(path.join(filesDir, 'proj', 'app.js'), 'console.log(1);\n');
// a log too large to check on the page's thread (#148), its key on the first line
fs.writeFileSync(path.join(filesDir, 'big.log'), ENV + 'k'.repeat(6 * 1024 * 1024));
for (const name of ['nohup.out', 'app.log.1', 'catalina.out']) fs.writeFileSync(path.join(filesDir, name), ENV + 'k'.repeat(6 * 1024 * 1024));
const errors = [];
let context;
try {
  context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    args: [
      '--headless=new',
      '--mute-audio',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`
    ],
    permissions: ['clipboard-read', 'clipboard-write']
  });
  let gumroadCalls = 0;
  await context.route('https://api.gumroad.com/**', (route) => {
    gumroadCalls += 1;
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, purchase: { product_id: 'bZpK_yrf74s1q7yszWnN-g==', refunded: false, chargebacked: false } }) });
  });
  await context.route(/^https:\/\/(chatgpt\.com|chat\.openai\.com|claude\.ai|gemini\.google\.com|copilot\.microsoft\.com|copilot\.com|www\.perplexity\.ai|chat\.deepseek\.com|grok\.com|chat\.mistral\.ai)\//, (route) => {
    const url = route.request().url();
    const body = FIXTURES[url] || SELF_FOCUSED[url] || (url === LAYOUT_URL ? LAYOUT : null);
    if (body) route.fulfill({ contentType: 'text/html', body });
    else route.fulfill({ status: 404, body: '' });
  });

  await context.route(OWN_SITE + '**', (route) => {
    route.fulfill({ contentType: 'text/html', body: page('Own AI portal fixture', '<textarea id="msg" aria-label="Message" data-editor></textarea>', false) });
  });

  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = new URL(sw.url()).host;
  console.log(`✓ service worker loaded (${extId})`);

  // first install opens the welcome / settings page
  const optionsUrl = `chrome-extension://${extId}/options.html`;
  const options = await installPage(context, optionsUrl);
  assert.ok(options, 'first install opens the settings page');
  await options.getByRole('heading', { name: 'How it works' }).waitFor();
  const snap = await options.locator('main').ariaSnapshot();
  for (const name of ['Company domains, one per line', 'Gumroad licence key', 'Mask secrets when I paste into an AI chat',
    'Address of an AI chat site', 'Add site']) {
    assert.ok(snap.includes(name), `options field named: ${name}`);
  }
  console.log('✓ settings page opens on install, every field has a name');

  // #132: the welcome page's fake .env, drawn whole at phone and desktop widths, then pasted into a chat it links
  for (const [width, height] of [[375, 812], [1280, 720]]) {
    await options.setViewportSize({ width, height });
    await options.getByRole('button', { name: 'Copy a sample .env' }).click();
    await options.getByRole('status').filter({ hasText: 'Copied 4 fake secrets.' }).waitFor({ timeout: 3000 });
    const drawn = await options.evaluate(() => ['#copySample', '#sample-status', '#sample-chats'].map((sel) => {
      const el = document.querySelector(sel);
      const r = el.getBoundingClientRect();
      const ok = r.width > 0 && r.left >= 0 && r.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1;
      return ok ? sel : `${sel} clipped: ${JSON.stringify({ left: r.left, right: r.right, sw: el.scrollWidth, cw: el.clientWidth })}`;
    }).concat(document.documentElement.scrollWidth <= innerWidth ? [] : ['page scrolls sideways']));
    assert.deepEqual(drawn, ['#copySample', '#sample-status', '#sample-chats'], `${width}px: the sample button, status and chats fit`);
  }
  assert.equal(await options.evaluate(() => navigator.clipboard.readText()), await options.evaluate(() => PasteShieldOptions.sampleEnv(PasteShieldSettings.t)),
    'the button copies the sample');
  const [trial] = await Promise.all([context.waitForEvent('page'), options.getByRole('status').getByRole('link', { name: 'Claude' }).click()]);
  trial.on('pageerror', (e) => errors.push(`sample: ${e.message}`));
  await trial.waitForLoadState();
  assert.equal(trial.url(), 'https://claude.ai/new');
  await trial.waitForTimeout(300);
  await trial.locator('[data-editor]').click();
  await trial.keyboard.press('ControlOrMeta+V');
  await trial.getByRole('status').filter({ hasText: 'PasteShield masked' }).waitFor({ timeout: 3000 });
  const trialText = await editorText(trial);
  for (const category of ['OPENAI_KEY', 'AWS_ACCESS_KEY', 'GITHUB_TOKEN', 'DB_URI']) assert.equal(namesOf(trialText, category).size, 1, `sample: ${category} in the chat`);
  assert.ok(!/Fake|AKIA/.test(trialText.replace(/^#.*$/m, '')), `sample: no fake value reaches the chat: ${JSON.stringify(trialText)}`);
  await trial.evaluate((names) => window.addReply(`Your keys: ${names.join(' and ')}.`), [keyIn(trialText), ...namesOf(trialText, 'GITHUB_TOKEN')]);
  await trial.waitForTimeout(1200);
  const trialCdp = await context.newCDPSession(trial);
  const trialDom = JSON.stringify((await trialCdp.send('DOM.getDocument', { depth: -1, pierce: true })).root);
  assert.ok(trialDom.includes('Fake0123456789abcdefghijklmnopqrstuv'), 'sample: the reply shows the real (fake) value on screen');
  assert.equal(await trial.evaluate(() => window.drawnAt('.reply')), 'PASTESHIELD-OVERLAY', 'sample: drawn over the placeholder');
  await trial.close();
  await options.setViewportSize({ width: 1280, height: 720 });
  console.log('✓ the welcome page copies a fake .env at 375 px and 1280 px; pasted into the Claude it links, it is masked and revealed (#132)');

  // #145: the welcome page links the editor extension in both stores, drawn whole and clear of its neighbours
  for (const [width, height] of [[1280, 800], [400, 800]]) {
    await options.setViewportSize({ width, height });
    const editors = options.locator('#editors');
    await editors.scrollIntoViewIfNeeded();
    const links = editors.getByRole('link');
    assert.deepEqual(await links.evaluateAll((as) => as.map((a) => [a.textContent, a.target, a.rel])),
      [['VS Code Marketplace', '_blank', 'noopener'], ['Open VSX (Cursor, Windsurf, VSCodium)', '_blank', 'noopener']], `${width}px: editor links`);
    const bad = await options.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const p = document.querySelector('#editors');
      const out = [];
      const [a, b] = [...p.querySelectorAll('a')].map((el) => [...el.getClientRects()]);
      if (a.some((r) => b.some((s) => hit(r, s)))) out.push('links overlap');
      for (const r of [...a, ...b]) if (r.width < 1 || r.left < 0 || r.right > innerWidth) out.push(`link outside: ${r.left}-${r.right}`);
      for (const sib of [p.previousElementSibling, p.nextElementSibling]) if (hit(box(p), box(sib))) out.push(`overlaps ${sib.tagName}`);
      if (document.documentElement.scrollWidth > innerWidth) out.push('page scrolls sideways');
      return out;
    });
    assert.deepEqual(bad, [], `${width}px: editor links drawn clear`);
    if (process.env.E2E_SHOTS) await options.screenshot({ path: `${process.env.E2E_SHOTS}/welcome-editors-${width}.png`, fullPage: true });
  }
  await options.setViewportSize({ width: 1280, height: 720 });
  console.log('✓ the welcome page links VS Code Marketplace and Open VSX at 1280 and 400 px, nothing overlaps (#145)');

  for (const [url, html] of Object.entries(FIXTURES)) {
    const p = await context.newPage();
    p.on('pageerror', (e) => errors.push(`${url}: ${e.message}`));
    await p.goto(url);
    await p.waitForTimeout(300);
    await pasteFromClipboard(p, ENV);
    await p.waitForFunction(() => {
      const el = document.querySelector('[data-editor]');
      return (el.value || el.textContent).match(/<OPENAI_KEY_\d{6}>/);
    }, null, { timeout: 5000 });
    const masked = await editorText(p);
    assert.ok(!masked.includes(SECRET), `${url}: the key never reaches the input`);
    assert.ok(!masked.includes('S3cretPassw0rd'), `${url}: the DB password never reaches the input`);
    assert.ok(masked.includes('DEBUG=true'), `${url}: the rest of the paste arrives`);
    const notice = p.getByRole('status');
    await assert.doesNotReject(notice.filter({ hasText: 'PasteShield masked' }).waitFor({ timeout: 3000 }));

    // a reply that quotes the placeholder shows the value on screen, but the page never holds it
    await p.evaluate((token) => window.addReply(`Rotate ${token} today; keep <UNKNOWN_KEY_9> as is.`), keyIn(masked));
    await p.waitForTimeout(1200);
    const cdp = await context.newCDPSession(p);
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const shown = [];
    const walk = (n) => {
      if (n.nodeName === 'PASTESHIELD-OVERLAY') for (const s of n.shadowRoots || []) shown.push(JSON.stringify(s));
      for (const c of n.children || []) walk(c);
    };
    walk(root);
    assert.equal(shown.length, 1, `${url}: one overlay`);
    assert.equal(shown[0].split(SECRET).length - 1, 1, `${url}: one placeholder revealed with the real value`);
    assert.equal(await p.evaluate(() => window.drawnAt('.reply')), 'PASTESHIELD-OVERLAY', `${url}: the value is drawn over the placeholder`);
    const leak = await p.evaluate((s) => document.documentElement.outerHTML.includes(s) || document.body.innerText.includes(s), SECRET);
    assert.equal(leak, false, `${url}: the page's DOM and text never hold the real value`);
    const replyText = await p.evaluate(() => document.querySelector('.reply').textContent);
    assert.ok(replyText.includes(keyIn(masked)) && replyText.includes('<UNKNOWN_KEY_9>'), `${url}: the page keeps the placeholders`);

    // copying the reply gives the real value of this tab's placeholder, unknown ones unchanged (#79)
    const copied = `Rotate ${SECRET} today; keep <UNKNOWN_KEY_9> as is.`;
    await p.evaluate(() => navigator.clipboard.writeText(''));
    await p.locator('.reply').selectText();
    await p.keyboard.press('ControlOrMeta+C');
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), copied, `${url}: selection copy has the real value`);
    await p.evaluate(() => navigator.clipboard.writeText(''));
    await p.locator('#copy-reply').click();
    assert.equal(await p.evaluate(() => window.copyResult), 'ok', `${url}: the page's copy resolves`);
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), copied, `${url}: the Copy button gives the real value`);
    const answers = await p.evaluate(() => window.copyAnswers);
    assert.ok(answers.length === 1 && !answers[0].includes(SECRET), `${url}: the page only learns that PasteShield copied`);
    await p.getByRole('status').filter({ hasText: 'Copied with 1 real value' }).waitFor({ timeout: 3000 });
    assert.equal(await p.evaluate((s) => document.documentElement.outerHTML.includes(s), SECRET), false, `${url}: copying put nothing in the page`);

    // an attached or dropped .env reaches the page with placeholders; an image goes as it is (#80)
    const envFile = { name: '.env', mimeType: '', buffer: Buffer.from(ENV) };
    await p.locator('#attach').setInputFiles([envFile, { name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }]);
    await p.waitForFunction(() => window.attached.length === 1, null, { timeout: 5000 });
    let [picked] = await p.evaluate(() => window.attached);
    assert.deepEqual(picked.map((f) => f.name), ['.env', 'shot.png'], `${url}: the page gets both files`);
    assert.ok(picked[0].text.match(/<OPENAI_KEY_\d{6}>/) && !picked[0].text.includes(SECRET), `${url}: the attached .env is masked`);
    assert.equal(picked[1].type, 'image/png', `${url}: the image goes as it is`);
    await p.getByRole('status').filter({ hasText: 'masked' }).filter({ hasText: 'in .env' }).waitFor({ timeout: 3000 });
    await p.getByRole('button', { name: 'Attach original' }).click();
    await p.waitForFunction(() => window.attached.length === 2, null, { timeout: 5000 });
    assert.ok((await p.evaluate(() => window.attached[1][0].text)).includes(SECRET), `${url}: Attach original gives the file picked`);
    await p.evaluate((text) => {
      const data = new DataTransfer();
      data.items.add(new File([text], 'app.env', { type: 'text/plain' }));
      document.querySelector('#dropzone').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    }, ENV);
    await p.waitForFunction(() => window.attached.length === 3, null, { timeout: 5000 });
    picked = (await p.evaluate(() => window.attached[2]))[0];
    assert.ok(picked.name === 'app.env' && !picked.text.includes(SECRET) && picked.text.match(/<OPENAI_KEY_\d{6}>/), `${url}: a dropped file is masked`);
    // files without a text extension are read when they have no type (#84); a pasted file is masked like a drop (#85)
    await p.locator('#attach').setInputFiles(['credentials', 'id_rsa', 'customers.csv'].map((f) => path.join(filesDir, f)));
    await p.waitForFunction(() => window.attached.length === 4, null, { timeout: 5000 });
    picked = (await p.evaluate(() => window.attached[3]));
    assert.deepEqual(picked.slice(0, 2).map((f) => [f.name, f.type]), [['credentials', ''], ['id_rsa', '']], `${url}: Chromium gives these files no type`);
    assert.ok(picked.slice(0, 2).every((f) => f.text.includes('<OPENAI_KEY_') && !f.text.includes(SECRET)), `${url}: credentials and id_rsa are masked`);
    assert.ok(picked[2].name === 'customers.csv' && csvMasked(picked[2].text), `${url}: cards and SSNs in an attached CSV are masked`);
    await p.getByRole('status').filter({ hasText: 'in credentials, id_rsa, customers.csv' }).waitFor({ timeout: 3000 });
    await p.evaluate((text) => {
      const data = new DataTransfer();
      data.items.add(new File([text], '.env', { type: '' }));
      data.setData('text/plain', '.env');
      document.querySelector('[data-editor]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, ENV);
    await p.waitForFunction(() => window.attached.length === 5, null, { timeout: 5000 });
    picked = (await p.evaluate(() => window.attached[4]))[0];
    assert.ok(picked.name === '.env' && !picked.text.includes(SECRET) && picked.text.includes('<OPENAI_KEY_'), `${url}: a pasted file is masked`);
    await p.getByRole('status').filter({ hasText: 'in .env' }).waitFor({ timeout: 3000 });
    await p.getByRole('button', { name: 'Dismiss' }).click();

    if (url === 'https://chatgpt.com/') {
      // a folder pick: the masked copy keeps its folder path in the page's world (#149)
      await p.locator('#dir').setInputFiles(path.join(filesDir, 'proj'));
      await p.waitForFunction(() => window.attached.length === 6, null, { timeout: 5000 });
      const folder = (await p.evaluate(() => window.attached[5])).sort((a, b) => a.name.localeCompare(b.name));
      assert.deepEqual(folder.map((f) => [f.name, f.rel]), [['.env', 'proj/.env'], ['app.js', 'proj/app.js']], `${url}: masked copies keep their folder path`);
      assert.ok(folder[0].text.includes('<OPENAI_KEY_') && !folder[0].text.includes(SECRET), `${url}: the folder's .env is masked`);
      await p.getByRole('status').filter({ hasText: 'in .env' }).waitFor({ timeout: 3000 });
      await p.getByRole('button', { name: 'Dismiss' }).click();
      // a text file over 5 MB is held back until "Attach unchecked", attached or dropped; a large image goes at once (#148)
      const held = p.getByRole('status').filter({ hasText: 'held back big.log: text files over 5 MB are too large to check' });
      await p.locator('#attach').setInputFiles(path.join(filesDir, 'big.log'));
      await held.waitFor({ timeout: 5000 });
      assert.equal(await p.evaluate(() => window.attached.length + ' ' + document.querySelector('#attach').files.length), '6 0', `${url}: a large log is held back`);
      await p.getByRole('button', { name: 'Attach unchecked' }).click();
      await p.waitForFunction(() => window.attached.length === 7, null, { timeout: 5000 });
      assert.ok((await p.evaluate(() => window.attached[6][0].text)).includes(SECRET), `${url}: Attach unchecked gives the file as it is`);
      const zone = await p.locator('#dropzone').boundingBox();
      const bigDrag = { x: zone.x + zone.width / 2, y: zone.y + zone.height / 2, data: { items: [], files: [path.join(filesDir, 'big.log')], dragOperationsMask: 1 } };
      for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, ...bigDrag });
      await held.waitFor({ timeout: 5000 });
      await p.getByRole('button', { name: 'Dismiss' }).click();
      await p.waitForTimeout(300);
      assert.equal(await p.evaluate(() => window.attached.length), 7, `${url}: a dismissed large drop never reaches the page`);
      await p.locator('#attach').setInputFiles({ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(6 * 1024 * 1024) });
      await p.waitForFunction(() => window.attached.length === 8, null, { timeout: 5000 });
      assert.equal(await held.count(), 0, `${url}: a large image goes without a word`);
      // a large file whose name says nothing is judged by its first 64 KB
      const heldAs = (name) => p.getByRole('status').filter({ hasText: `held back ${name}: text files over 5 MB` });
      for (const name of ['nohup.out', 'app.log.1', 'catalina.out']) {
        for (const mimeType of ['', 'application/octet-stream']) {
          await p.locator('#attach').setInputFiles({ name, mimeType, buffer: fs.readFileSync(path.join(filesDir, name)) });
          await heldAs(name).waitFor({ timeout: 5000 });
          await p.getByRole('button', { name: 'Dismiss' }).click();
          await p.locator('#dropzone').evaluate((el, [n, type, env]) => {
            const data = new DataTransfer();
            data.items.add(new File([env, 'k'.repeat(6 * 1024 * 1024)], n, { type }));
            el.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true, composed: true }));
          }, [name, mimeType, ENV]);
          await heldAs(name).waitFor({ timeout: 5000 });
          await p.getByRole('button', { name: 'Dismiss' }).click();
        }
      }
      assert.equal(await p.evaluate(() => window.attached.length), 8, `${url}: large logs of unknown type never reach the page unasked`);
      await p.locator('#attach').setInputFiles({ name: 'core.1', mimeType: '', buffer: Buffer.alloc(6 * 1024 * 1024) });
      await p.waitForFunction(() => window.attached.length === 9, null, { timeout: 5000 });
      assert.equal(await heldAs('core.1').count(), 0, `${url}: a large binary goes without a word`);
    }

    // the host's own uploader, through the browser's file chooser and a desktop drop of a real file (CDP) (#80)
    const host = Object.keys(UPLOADERS).find((k) => html.includes(UPLOADERS[k][0]));
    if (host) {
      await p.evaluate(() => { window.hostFiles.length = 0; });
      const chooser = p.waitForEvent('filechooser');
      await p.locator('#host-attach').click();
      await (await chooser).setFiles([path.join(filesDir, '.env'), path.join(filesDir, 'shot.png')]);
      await p.waitForFunction(() => window.hostFiles.length === 1, null, { timeout: 5000 });
      let [got] = await p.evaluate(() => window.hostFiles);
      assert.deepEqual([got.how, ...got.list.map((f) => f.name)], ['pick', '.env', 'shot.png'], `${url}: the ${host} uploader gets both picked files`);
      assert.ok(got.list[0].text.match(/<OPENAI_KEY_\d{6}>/) && !got.list[0].text.includes(SECRET), `${url}: the ${host} uploader gets the masked .env`);
      await p.getByRole('status').filter({ hasText: 'in .env' }).waitFor({ timeout: 3000 });
      await p.getByRole('button', { name: 'Dismiss' }).click();
      const box = await p.locator('#host-drop').boundingBox();
      const drag = { x: box.x + box.width / 2, y: box.y + box.height / 2, data: { items: [], files: [path.join(filesDir, 'deploy.env')], dragOperationsMask: 1 } };
      for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, ...drag });
      await p.waitForFunction(() => window.hostFiles.length === 2, null, { timeout: 5000 });
      await p.waitForTimeout(300);
      const drops = await p.evaluate(() => window.hostFiles.slice(1));
      assert.equal(drops.length, 1, `${url}: the ${host} uploader gets one drop`);
      assert.ok(drops[0].how === 'drop' && drops[0].list[0].name === 'deploy.env' && drops[0].list[0].text.match(/<OPENAI_KEY_\d{6}>/)
        && !drops[0].list[0].text.includes(SECRET), `${url}: the ${host} uploader gets the dropped file masked`);
      await p.getByRole('button', { name: 'Dismiss' }).click();
    }

    // the page's own nodes are never replaced, so a framework can remove them; split placeholders are revealed too
    await p.evaluate((token) => window.addOwnedReply(token), keyIn(masked));
    await p.waitForTimeout(800);
    assert.equal(await p.evaluate(() => window.drawnAt('pre.split')), 'PASTESHIELD-OVERLAY', `${url}: a placeholder split by a highlighter is revealed (#66)`);
    assert.equal(await p.evaluate(() => window.drawnAt('p.owned')), 'PASTESHIELD-OVERLAY', `${url}: revealed in a page-owned node`);
    await p.evaluate(() => window.finishOwnedReply());
    await p.waitForTimeout(100);
    assert.equal(await p.evaluate(() => document.querySelector('p.owned').textContent), 'Done.', `${url}: the page updates its own nodes (#69)`);

    // a fresh paste, then "Paste original" puts the real values back into the input
    await p.evaluate(() => {
      const el = document.querySelector('[data-editor]');
      if (el.tagName === 'TEXTAREA') el.value = ''; else el.textContent = '';
    });
    await pasteFromClipboard(p, ENV);
    // the notice stays while focused; Escape closes it and focus returns to the input (#67)
    await p.getByRole('button', { name: 'Dismiss' }).focus();
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(() => document.activeElement.hasAttribute('data-editor')), true, `${url}: focus returns to the input`);
    await p.evaluate(() => {
      const el = document.querySelector('[data-editor]');
      if (el.tagName === 'TEXTAREA') el.value = ''; else el.textContent = '';
    });
    await pasteFromClipboard(p, ENV);
    await p.getByRole('button', { name: 'Paste original' }).click();
    await p.waitForFunction((s) => {
      const el = document.querySelector('[data-editor]');
      return (el.value || el.textContent).includes(s);
    }, SECRET, { timeout: 5000 });
    const original = await editorText(p);
    assert.ok(original.includes(DB) && !/<[A-Z_]+_\d+>/.test(original), `${url}: Paste original restores every value`);
    // Paste original is the user's choice: the next send goes out as it is (#103)
    await p.keyboard.press('Enter');
    await p.waitForTimeout(200);
    const keptSend = await p.evaluate(() => window.sent.splice(0));
    assert.ok(keptSend.length === 1 && keptSend[0].includes(SECRET), `${url}: Enter after Paste original sends the original`);
    assert.equal(await p.getByRole('status').filter({ hasText: 'before sending' }).count(), 0, `${url}: no second stop after Paste original`);

    // typed text is checked when it is sent (#95): Enter or Send with a typed key is stopped once and masked
    const clearEditor = () => p.evaluate(() => {
      const el = document.querySelector('[data-editor]');
      if (el.tagName === 'TEXTAREA') el.value = ''; else el.textContent = '';
    });
    const sentList = () => p.evaluate(() => window.sent);
    await clearEditor();
    await p.locator('[data-editor]').click();
    await p.keyboard.type('my key ' + SECRET);
    await p.keyboard.press('Enter');
    assert.deepEqual(await sentList(), [], `${url}: Enter with a typed key is stopped`);
    const typed = await editorText(p);
    assert.ok(/^my key <OPENAI_KEY_\d{6}>\s*$/.test(typed), `${url}: the composer holds the masked text only: ${JSON.stringify(typed)}`);
    await p.getByRole('status').filter({ hasText: 'before sending. Press Enter again' }).waitFor({ timeout: 3000 });
    await p.keyboard.press('Enter');
    let sent = await sentList();
    assert.ok(sent.length === 1 && sent[0].match(/<OPENAI_KEY_\d{6}>/) && !sent[0].includes(SECRET), `${url}: the next Enter sends the masked text`);
    await p.keyboard.type('line ' + SECRET);
    await p.keyboard.press('Shift+Enter');
    assert.ok((await editorText(p)).includes(SECRET) && (await sentList()).length === 1, `${url}: Shift+Enter is a new line, not a send`);
    await p.locator('#send').click();
    assert.equal((await sentList()).length, 1, `${url}: the Send button with a typed key is stopped`);
    assert.ok(!(await editorText(p)).includes(SECRET), `${url}: Send masks the composer`);
    await p.getByRole('status').filter({ hasText: 'Click Send again' }).waitFor({ timeout: 3000 });
    await p.locator('#send').click();
    sent = await sentList();
    assert.ok(sent.length === 2 && !sent[1].includes(SECRET), `${url}: the next click sends the masked text`);
    await p.locator('[data-editor]').click();
    await p.keyboard.type('raw ' + SECRET);
    await p.keyboard.press('Enter');
    await p.getByRole('button', { name: 'Keep original' }).click();
    await p.getByRole('status').filter({ hasText: 'original text is back' }).waitFor({ timeout: 3000 });
    await p.keyboard.press('Enter');
    sent = await sentList();
    assert.ok(sent.length === 3 && sent[2].includes(SECRET), `${url}: Keep original sends the text as typed`);
    console.log(`✓ ${url}: masked on paste, revealed locally, copied with real values, files masked${host ? ` (also by the ${host} uploader: chooser and desktop drop)` : ''}, Paste original restores, typed keys masked at send`);
    await p.close();
  }

  // the notice never covers the composer or its Send button, at laptop and phone sizes (#97)
  for (const [width, height] of [[1280, 800], [1440, 900], [390, 844], [844, 390]]) {
    const p = await context.newPage();
    await p.setViewportSize({ width, height });
    await p.goto(LAYOUT_URL);
    await p.waitForTimeout(300);
    await pasteFromClipboard(p, ENV);
    await p.getByRole('status').filter({ hasText: 'PasteShield masked' }).waitFor({ timeout: 3000 });
    await p.waitForTimeout(100);
    const at = await p.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      const send = box(document.querySelector('#send'));
      const hit = document.elementFromPoint(send.left + send.width / 2, send.top + send.height / 2);
      const panel = box(document.querySelector('pasteshield-notice').shadowRoot.querySelector('.panel'));
      const form = box(document.querySelector('form'));
      const overlap = panel.left < form.right && form.left < panel.right && panel.top < form.bottom && form.top < panel.bottom;
      const inside = panel.left >= 0 && panel.top >= 0 && panel.right <= innerWidth && panel.bottom <= innerHeight;
      return { hit: hit && hit.id, overlap, inside };
    });
    assert.deepEqual(at, { hit: 'send', overlap: false, inside: true }, `${width}x${height}: the notice leaves the composer and Send free`);
    await p.close();
  }
  console.log('✓ the notice sits above the composer at 1280x800, 1440x900, 390x844 and 844x390 (#97)');

  for (const url of Object.keys(SELF_FOCUSED)) {
    const p = await context.newPage();
    p.on('pageerror', (e) => errors.push(`${url}: ${e.message}`));
    await p.goto(url);
    await p.waitForTimeout(300);
    assert.equal(await p.evaluate(() => document.activeElement.hasAttribute('data-editor')), true, `${url}: the page focused its composer`);
    await p.keyboard.type('deploy with key ' + SECRET);
    await p.locator('#send').click();
    assert.deepEqual(await p.evaluate(() => window.sent), [], `${url}: Send with a typed key is stopped`);
    const typed = await editorText(p);
    assert.ok(typed.match(/<OPENAI_KEY_\d{6}>/) && !typed.includes(SECRET), `${url}: the composer holds the masked text: ${JSON.stringify(typed)}`);
    await p.close();
  }
  console.log('✓ a composer the page focused on load is checked on a Send click (#102)');

  // #129: a free user's first 3 names are masked; a 4th offers Pro and is left alone
  const namesField = options.getByLabel('Names and words to mask, one per line, for example Acme Corp');
  await namesField.fill('Project Falcon\nAcme Corp\nJane Doe\nDee');
  await namesField.blur();
  await options.getByText('Without Pro only your first 3 names are masked; Pro masks all 4.').waitFor({ timeout: 5000 });
  const named = await context.newPage();
  await named.goto('https://claude.ai/new');
  await named.waitForTimeout(800);
  // #137: a listed name inside a secret value leaves the whole value masked
  const tail = '7Hq2mZ9x' + 'V4kR8tW1yB6n';
  await pasteFromClipboard(named, `Ask Acme Corp's Jane Doe about Dee, API_SECRET="Jane Doe ${tail}"`);
  await named.waitForFunction(() => document.querySelector('[data-editor]').textContent.includes('API_SECRET'), null, { timeout: 5000 });
  assert.match((await editorText(named)).trim(), /^Ask (<NAME_\d{6}>)'s (?!\1)<NAME_\d{6}> about Dee, API_SECRET="<ENV_SECRET_\d{6}>"$/);
  await named.close();
  console.log('✓ names to mask: a free user\'s first 3 are masked, the 4th offers Pro (#129), a name inside a secret keeps it masked (#137)');

  // #175: a reply from before a reload never shows the key pasted after it
  const reloaded = await context.newPage();
  await reloaded.goto('https://claude.ai/new');
  const pasteKey = async (key) => {
    await reloaded.waitForTimeout(800);
    await pasteFromClipboard(reloaded, 'OPENAI_API_KEY=' + key);
    await reloaded.waitForFunction(() => document.querySelector('[data-editor]').textContent.match(/<OPENAI_KEY_\d{6}>/), null, { timeout: 5000 });
    return keyIn(await editorText(reloaded));
  };
  const nameA = await pasteKey(SECRET);
  await reloaded.reload();
  await reloaded.evaluate((name) => window.addReply(`Rotate ${name} today.`), nameA);
  const nameB = await pasteKey(SECRET.slice(0, -4) + 'Zq7W');
  assert.notEqual(nameB, nameA, 'a reload never reuses a placeholder name');
  await reloaded.getByRole('button', { name: 'Dismiss' }).click();
  await reloaded.waitForTimeout(1200);
  assert.notEqual(await reloaded.evaluate(() => window.drawnAt('.reply')), 'PASTESHIELD-OVERLAY', 'the old reply keeps its placeholder');
  await reloaded.close();
  console.log('✓ after a reload an old reply keeps its placeholder when another key is pasted (#175)');

  // Pro: a verified key applies company domains (the content script relays the check through the worker)
  await options.getByLabel('Company domains, one per line').fill('corp.example');
  await options.getByLabel('Company domains, one per line').blur();
  await options.getByLabel('Gumroad licence key').fill('TESTKEY-1234-ABCD-5678');
  await options.getByRole('button', { name: 'Activate' }).click();
  await options.getByText('PasteShield Pro is active').waitFor({ timeout: 5000 });
  assert.equal(await options.locator('#names-pro').isHidden(), true, 'Pro covers every name (#129)');
  const pro = await context.newPage();
  await pro.goto('https://claude.ai/new');
  await pro.waitForTimeout(800);
  await pasteFromClipboard(pro, 'see https://build.corp.example/jobs');
  await pro.waitForFunction(() => document.querySelector('[data-editor]').textContent.match(/<COMPANY_DOMAIN_\d{6}>/), null, { timeout: 5000 });
  assert.ok(gumroadCalls >= 2, 'options page and content script each checked the key');
  console.log('✓ Pro key activates; company domains are masked in the chat');
  await pro.close();

  // Pro (#89): the user adds their own AI site; both content scripts are registered for it and a paste there is masked
  await options.getByLabel('Address of an AI chat site, for example https://ai.example.com').fill('ai.example.test');
  await options.getByRole('button', { name: 'Add site' }).click();
  await options.getByText('PasteShield now protects https://ai.example.test.').waitFor({ timeout: 5000 });
  const registered = await sw.evaluate(() => chrome.scripting.getRegisteredContentScripts());
  assert.deepEqual(registered.map((r) => [r.id, r.matches, r.world]).sort(),
    [['pasteshield-custom-sites', [OWN_SITE + '*'], 'ISOLATED'], ['pasteshield-custom-sites-page', [OWN_SITE + '*'], 'MAIN']]);
  const own = await context.newPage();
  own.on('pageerror', (e) => errors.push(`${OWN_SITE}: ${e.message}`));
  await own.goto(OWN_SITE);
  await own.waitForTimeout(800);
  await pasteFromClipboard(own, ENV);
  await own.waitForFunction(() => document.querySelector('[data-editor]').value.match(/<OPENAI_KEY_\d{6}>/), null, { timeout: 5000 });
  assert.ok(!(await editorText(own)).includes(SECRET), 'own site: the key never reaches the input');
  assert.equal(await own.evaluate(() => /\[native code\]/.test(String(Clipboard.prototype.writeText))), false, 'own site: the page-world copy script runs');

  // #120: the toolbar popup, opened as a tab (so its own page is the active tab); the chat tab answers with a count only
  const popup = await context.newPage();
  popup.on('pageerror', (e) => errors.push(`popup: ${e.message}`));
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await popup.waitForFunction(() => document.getElementById('state').textContent.length > 0, null, { timeout: 5000 });
  const askTab = () => popup.evaluate(async (match) => {
    const [t] = await chrome.tabs.query({ url: match });
    return chrome.tabs.sendMessage(t.id, { type: 'pasteshield:status' });
  }, OWN_SITE + '*');
  const tabStatus = await askTab();
  assert.ok(tabStatus.covered && tabStatus.masked >= 1, `popup: the tab reports its masked count (${JSON.stringify(tabStatus)})`);
  assert.deepEqual(Object.keys(tabStatus).sort(), ['covered', 'masked'], 'popup: no value or placeholder leaves the tab');
  const toggle = popup.getByLabel('Mask secrets when I paste into an AI chat');
  await toggle.uncheck();
  assert.equal((await popup.evaluate(() => chrome.storage.local.get('enabled'))).enabled, false, 'popup: the switch turns masking off');
  assert.deepEqual(await askTab(), tabStatus, 'popup: the switch is not the tab\'s to report, so a licensed site stays covered (#128)');
  await toggle.check();
  assert.equal((await popup.evaluate(() => chrome.storage.local.get('enabled'))).enabled, true);
  await popup.close();
  console.log('✓ popup opens without errors, reads a tab\'s masked count and switches masking');
  await own.close();
  await options.getByRole('button', { name: 'Remove key' }).click();
  await options.getByText('Licence key removed.').waitFor({ timeout: 5000 });
  assert.deepEqual(await sw.evaluate(() => chrome.scripting.getRegisteredContentScripts()), [], 'no licence key, no own sites');
  console.log('✓ Pro own AI site: added in settings, registered, paste masked there; removing the key unregisters it');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('✓ e2e passed');
} finally {
  if (context) await context.close();
  fs.rmSync(userDataDir, { recursive: true, force: true });
  fs.rmSync(extDir, { recursive: true, force: true });
  fs.rmSync(filesDir, { recursive: true, force: true });
}

// #119: an AI chat tab that was open before the install masks the first paste without a reload. The shipped package
// (no test host access) is installed through CDP after the tab has loaded, so only the install-time injection covers it.
const lateDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pasteshield-e2e-late-'));
let late;
try {
  late = await chromium.launchPersistentContext(lateDataDir, {
    headless: false,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--headless=new', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND', '--enable-unsafe-extension-debugging'],
    permissions: ['clipboard-read', 'clipboard-write']
  });
  const [openUrl, openHtml] = Object.entries(FIXTURES)[0];
  await late.route(openUrl, (route) => route.fulfill({ contentType: 'text/html', body: openHtml }));
  const tab = await late.newPage();
  const tabErrors = [];
  tab.on('pageerror', (e) => tabErrors.push(e.message));
  await tab.goto(openUrl);
  assert.equal(await tab.evaluate(() => /\[native code\]/.test(String(Clipboard.prototype.writeText))), true, 'nothing runs in the tab before the install');
  const cdp = await late.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: chromiumBuild.dir });
  const welcomeUrl = `chrome-extension://${id}/options.html`;
  const welcome = await installPage(late, welcomeUrl);
  assert.ok(welcome, 'the install opens the welcome page');
  await welcome.getByRole('status').filter({ hasText: 'Your open AI chat tabs are protected now.' }).waitFor({ timeout: 5000 });
  await tab.bringToFront();
  await pasteFromClipboard(tab, ENV);
  await tab.waitForFunction(() => {
    const el = document.querySelector('[data-editor]');
    return (el.value || el.textContent).match(/<OPENAI_KEY_\d{6}>/);
  }, null, { timeout: 5000 });
  const text = await editorText(tab);
  assert.ok(!text.includes(SECRET) && namesOf(text, 'OPENAI_KEY').size === 1, `the first paste is masked once: ${JSON.stringify(text)}`);
  assert.equal(await tab.evaluate(() => /\[native code\]/.test(String(Clipboard.prototype.writeText))), false, 'the page-world copy script runs');
  assert.deepEqual(tabErrors, [], 'no page errors in the open tab');
  console.log('✓ a chat tab open before the install is protected at once, and the welcome page says so (#119)');
} finally {
  if (late) await late.close();
  fs.rmSync(lateDataDir, { recursive: true, force: true });
}

// #205: the browser in each language. Its store name, settings page, popup states and chat notice show that language
// only, and nothing is cut off or runs outside: the settings at 1280 and 375 px, the popup at its 300 x 600 px.
const messagesOf = (locale) => JSON.parse(fs.readFileSync(path.join(chromiumBuild.dir, '_locales', locale, 'messages.json'), 'utf8'));
const english = messagesOf('en');
const drawnBadly = (root) => {
  const out = [];
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > width) out.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${width})`);
  for (const el of (root || document.body).querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !el.textContent.trim() || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
    const what = `${el.tagName} "${el.textContent.trim().slice(0, 40)}"`;
    if (r.left < -0.5 || r.right > width + 0.5) out.push(`${what} outside: ${r.left}-${r.right}`);
    if (el.tagName !== 'TEXTAREA' && getComputedStyle(el).display !== 'inline' && el.scrollWidth > el.clientWidth + 1) out.push(`${what} cut off`);
  }
  return out;
};
// Linux takes the interface language from LANGUAGE. macOS takes it only from the system or an argument pair that headless
// Chromium reads as a second page to open, so there CI is the check.
const LANGUAGES = process.platform === 'darwin' ? [] : [['en', 'en-US'], ['zh_CN', 'zh-CN'], ['ja', 'ja'], ['de', 'de']];
if (!LANGUAGES.length) console.log('- languages (#205): not checked on macOS; CI draws all four on Linux');
for (const [locale, lang] of LANGUAGES) {
  const messages = messagesOf(locale);
  const pieces = locale === 'en' ? [] : Object.keys(english).flatMap((key) => english[key].message.split(/\{\d\}/).map((s) => s.trim())
    .filter((s) => /[a-z]{2}.* .*[a-z]{2}/i.test(s) && !messages[key].message.includes(s)));
  const checkText = (text, where) => {
    for (const piece of pieces) assert.ok(!text.includes(piece), `${locale} ${where}: English left: "${piece}"`);
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pasteshield-e2e-lang-'));
  let browser;
  try {
    browser = await chromium.launchPersistentContext(dir, {
      headless: false,
      args: ['--headless=new', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND', `--lang=${lang}`,
        `--disable-extensions-except=${chromiumBuild.dir}`, `--load-extension=${chromiumBuild.dir}`],
      env: { ...process.env, LANGUAGE: lang.replace('-', '_') },
      permissions: ['clipboard-read', 'clipboard-write']
    });
    const [chatUrl, chatHtml] = Object.entries(FIXTURES)[0];
    await browser.route(chatUrl, (route) => route.fulfill({ contentType: 'text/html', body: chatHtml }));
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker', { timeout: 15000 });
    const shots = process.env.E2E_SHOTS;
    const shown = await worker.evaluate(() => { const m = chrome.runtime.getManifest(); return [m.name, m.description, chrome.i18n.getUILanguage()]; });
    assert.deepEqual(shown.slice(0, 2), [messages.extName.message, messages.extDescription.message], `${locale}: store name and description (browser language ${shown[2]})`);

    const settingsUrl = `chrome-extension://${new URL(worker.url()).host}/options.html`;
    assert.ok(await installPage(browser, settingsUrl), `${locale}: settings page opens on install`);
    const p = await browser.newPage();
    await p.goto(settingsUrl);
    await p.evaluate(() => chrome.storage.local.set({ namesToMask: ['a', 'b', 'c', 'd'], customSites: ['https://ai.example.com/*'] }));
    await p.reload();
    await p.locator('#siteList li').waitFor();
    await p.locator('#copySample').click();
    await p.locator('#sample-chats a').first().waitFor();
    await p.locator('#activate').click();
    await p.locator('#names-note').filter({ hasText: '4' }).waitFor();
    // the box and the notes that only some users see
    await p.evaluate(() => { for (const id of ['managed', 'open-tabs', 'sample-manual']) document.getElementById(id).hidden = false;
      document.getElementById('open-tabs').textContent = PasteShieldSettings.t('tabsFailed'); });
    assert.equal(await p.evaluate(() => document.documentElement.lang), messages.htmlLang.message);
    checkText(await p.evaluate(() => document.title + '\n' + document.body.innerText), 'settings');
    for (const [width, height] of [[1280, 800], [375, 800]]) {
      await p.setViewportSize({ width, height });
      assert.deepEqual(await p.evaluate(drawnBadly), [], `${locale}: settings at ${width}px`);
      if (shots) await p.screenshot({ path: `${shots}/${locale}-settings-${width}.png`, fullPage: true });
    }

    await p.setViewportSize({ width: 300, height: 600 });
    await p.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
    const states = [['other', 'about:blank', {}], ['open', 'https://assistant.long-company-name.example.com/', {}], ['needs_pro', 'https://ai.example.com/', {}],
      ['on', 'https://chatgpt.com/', {}, 12], ['reload', 'https://chatgpt.com/', {}], ['off', 'https://chatgpt.com/', { enabled: false }],
      ['protect', 'https://assistant.long-company-name.example.com/', { licenseKey: 'K' }], ['managed', 'https://claude.ai/', {}, 1]];
    for (const [state, url, stored, count] of states) {
      await p.evaluate(({ url, stored, count, managed }) => PasteShieldPopup.init({
        document,
        settings: PasteShieldSettings,
        sites: PasteShieldSites,
        ext: {
          i18n: chrome.i18n,
          runtime: chrome.runtime,
          storage: { local: { get: async () => ({ customSites: ['https://ai.example.com/*'], ...stored }) }, managed: { get: async () => managed } },
          tabs: { query: async () => [{ id: 1, url }], sendMessage: async () => (count ? { masked: count, covered: true } : null) }
        }
      }).ready, { url, stored, count, managed: state === 'managed' ? { enabled: true } : {} });
      checkText(await p.evaluate(() => document.body.innerText), `popup ${state}`);
      assert.deepEqual(await p.evaluate(drawnBadly), [], `${locale}: popup ${state}`);
      assert.ok(await p.evaluate(() => document.querySelector('main').getBoundingClientRect().bottom <= 600), `${locale}: popup ${state} fits 600px`);
      if (shots) await p.screenshot({ path: `${shots}/${locale}-popup-${state}.png` });
    }

    for (const [width, height] of [[1280, 800], [375, 800]]) {
      await p.setViewportSize({ width, height });
      await p.goto(chatUrl);
      await p.waitForTimeout(300);
      await pasteFromClipboard(p, ENV);
      const panel = p.locator('pasteshield-notice .panel');
      await panel.getByRole('status').filter({ hasText: 'OPENAI_KEY' }).waitFor({ timeout: 5000 });
      assert.deepEqual(await panel.getByRole('button').allTextContents(), [messages.pasteOriginal.message, messages.dismiss.message]);
      checkText(await panel.innerText(), 'notice');
      const bad = await panel.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const inside = [...el.querySelectorAll('button,[role="status"]')].every((c) => {
          const r = c.getBoundingClientRect();
          return r.left >= box.left && r.right <= box.right && r.bottom <= box.bottom && c.scrollWidth <= c.clientWidth + 1;
        });
        return inside && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight ? '' : JSON.stringify(box);
      });
      assert.equal(bad, '', `${locale}: notice at ${width}px`);
      if (shots) await p.screenshot({ path: `${shots}/${locale}-notice-${width}.png` });
    }
    console.log(`✓ ${locale}: name, settings, ${states.length} popup states and the chat notice are in the browser's language, nothing cut off (#205)`);
  } finally {
    if (browser) await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
