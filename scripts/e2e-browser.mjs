#!/usr/bin/env node
/**
 * Real-extension e2e for the PasteShield browser extension (#65).
 * Loads dist/browser/chromium unpacked in muted headless Chromium (--headless=new, --mute-audio), serves local
 * fixtures of each supported chat page on its real URL (Playwright routes; every DNS lookup is blocked, so no
 * request leaves the machine) and pastes a sample .env into each chat input like a user (clipboard + Ctrl/Cmd+V).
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

const editorScript = (selfHandled) => `
  const editor = document.querySelector('[data-editor]');
  ${selfHandled ? `editor.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    for (const line of text.split('\\n')) { const p = document.createElement('p'); p.textContent = line; editor.appendChild(p); }
  });` : ''}
  window.addReply = (text) => {
    const div = document.createElement('div'); div.className = 'reply'; document.querySelector('#replies').appendChild(div);
    // streamed in pieces, like a chat reply
    let i = 0; const step = () => { div.textContent = text.slice(0, i += 7); if (i < text.length) setTimeout(step, 20); }; step();
  };
  // like React: keeps its own text node and later removes it (#69), and a highlighter that splits the placeholder (#66)
  window.addOwnedReply = () => {
    const p = document.createElement('p'); p.className = 'owned'; const t = document.createTextNode('Rotate <OPENAI_KEY_1> today.');
    p.appendChild(t); document.querySelector('#replies').appendChild(p);
    window.finishOwnedReply = () => { p.removeChild(t); const b = document.createElement('strong'); b.textContent = 'Done.'; p.appendChild(b); };
    const pre = document.createElement('pre'); pre.className = 'split';
    pre.innerHTML = 'export KEY=<span class="token operator">&lt;</span>OPENAI_KEY_<span>1&gt;</span>';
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
  const keep = (files) => Promise.all([...files].map((f) => f.text().then((t) => ({ name: f.name, type: f.type, text: t }))))
    .then((list) => window.attached.push(list));
  document.querySelector('#attach').addEventListener('change', (e) => keep(e.target.files));
  const zone = document.querySelector('#dropzone');
  zone.addEventListener('dragover', (e) => e.preventDefault());
  zone.addEventListener('drop', (e) => { e.preventDefault(); keep(e.dataTransfer.files); });
  // the centre of the first placeholder in \`sel\`: what is drawn there
  window.drawnAt = (sel) => {
    const el = document.querySelector(sel); const at = el.textContent.indexOf('<OPENAI_KEY_1>');
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const r = document.createRange(); let pos = 0;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const len = n.nodeValue.length;
      if (pos <= at && at < pos + len) r.setStart(n, at - pos);
      if (pos < at + 14 && at + 14 <= pos + len) r.setEnd(n, at + 14 - pos);
      pos += len;
    }
    const b = r.getClientRects()[0];
    return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2).tagName;
  };`;

const page = (title, editorHtml, selfHandled) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
<body><main><div id="replies"></div><button id="copy-reply" type="button">Copy</button><input id="attach" type="file" multiple><div id="dropzone">Drop files</div>${editorHtml}</main><script>${editorScript(selfHandled)}</script></body></html>`;

const FIXTURES = {
  'https://chatgpt.com/': page('ChatGPT fixture', '<div id="prompt-textarea" class="ProseMirror" contenteditable="true" data-editor></div>', true),
  'https://chat.openai.com/': page('ChatGPT legacy fixture', '<textarea id="prompt" aria-label="Message" data-editor></textarea>', false),
  'https://claude.ai/new': page('Claude fixture', '<div class="ProseMirror" contenteditable="true" aria-label="Write your prompt" data-editor></div>', true),
  'https://gemini.google.com/app': page('Gemini fixture', '<rich-textarea><div class="ql-editor" contenteditable="true" role="textbox" aria-label="Enter a prompt" data-editor></div></rich-textarea>', false),
  'https://copilot.microsoft.com/': page('Copilot fixture', '<textarea id="userInput" placeholder="Message Copilot" aria-label="Message Copilot" data-editor></textarea>', false),
  'https://www.perplexity.ai/': page('Perplexity fixture', '<div id="ask-input" contenteditable="true" data-lexical-editor="true" role="textbox" aria-label="Ask anything" data-editor></div>', true),
  'https://chat.deepseek.com/': page('DeepSeek fixture', '<textarea id="chat-input" placeholder="Message DeepSeek" aria-label="Message DeepSeek" data-editor></textarea>', false),
  'https://grok.com/': page('Grok fixture', '<div class="tiptap ProseMirror" contenteditable="true" aria-label="Ask Grok anything" data-editor></div>', true),
  'https://chat.mistral.ai/chat': page('Le Chat fixture', '<div class="ProseMirror" contenteditable="true" aria-label="Ask Le Chat" data-editor></div>', true)
};

const editorText = (p) => p.evaluate(() => {
  const el = document.querySelector('[data-editor]');
  return el.tagName === 'TEXTAREA' ? el.value : el.innerText;
});

async function pasteFromClipboard(p, text) {
  await p.evaluate((t) => navigator.clipboard.writeText(t), text);
  await p.locator('[data-editor]').click();
  await p.keyboard.press('ControlOrMeta+V');
}

const { results } = build();
const chromiumBuild = results.find((r) => r.target === 'chromium');
assert.deepEqual(chromiumBuild.problems, []);
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pasteshield-e2e-'));
const errors = [];
let context;
try {
  context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    args: [
      '--headless=new',
      '--mute-audio',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      `--disable-extensions-except=${chromiumBuild.dir}`,
      `--load-extension=${chromiumBuild.dir}`
    ],
    permissions: ['clipboard-read', 'clipboard-write']
  });
  let gumroadCalls = 0;
  await context.route('https://api.gumroad.com/**', (route) => {
    gumroadCalls += 1;
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, purchase: { product_id: 'bZpK_yrf74s1q7yszWnN-g==', refunded: false, chargebacked: false } }) });
  });
  await context.route(/^https:\/\/(chatgpt\.com|chat\.openai\.com|claude\.ai|gemini\.google\.com|copilot\.microsoft\.com|www\.perplexity\.ai|chat\.deepseek\.com|grok\.com|chat\.mistral\.ai)\//, (route) => {
    const url = route.request().url();
    if (FIXTURES[url]) route.fulfill({ contentType: 'text/html', body: FIXTURES[url] });
    else route.fulfill({ status: 404, body: '' });
  });

  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = new URL(sw.url()).host;
  console.log(`✓ service worker loaded (${extId})`);

  // first install opens the welcome / settings page
  const optionsUrl = `chrome-extension://${extId}/options.html`;
  for (let i = 0; i < 50 && !context.pages().some((p) => p.url() === optionsUrl); i += 1) await new Promise((r) => setTimeout(r, 100));
  const options = context.pages().find((p) => p.url() === optionsUrl);
  assert.ok(options, 'first install opens the settings page');
  await options.getByRole('heading', { name: 'How it works' }).waitFor();
  const snap = await options.locator('main').ariaSnapshot();
  for (const name of ['Company domains, one per line', 'Gumroad licence key', 'Mask secrets when I paste into an AI chat']) {
    assert.ok(snap.includes(name), `options field named: ${name}`);
  }
  console.log('✓ settings page opens on install, every field has a name');

  for (const [url, html] of Object.entries(FIXTURES)) {
    const p = await context.newPage();
    p.on('pageerror', (e) => errors.push(`${url}: ${e.message}`));
    await p.goto(url);
    await p.waitForTimeout(300);
    await pasteFromClipboard(p, ENV);
    await p.waitForFunction(() => {
      const el = document.querySelector('[data-editor]');
      return (el.value || el.textContent).includes('<OPENAI_KEY_1>');
    }, null, { timeout: 5000 });
    const masked = await editorText(p);
    assert.ok(!masked.includes(SECRET), `${url}: the key never reaches the input`);
    assert.ok(!masked.includes('S3cretPassw0rd'), `${url}: the DB password never reaches the input`);
    assert.ok(masked.includes('DEBUG=true'), `${url}: the rest of the paste arrives`);
    const notice = p.getByRole('status');
    await assert.doesNotReject(notice.filter({ hasText: 'PasteShield masked' }).waitFor({ timeout: 3000 }));

    // a reply that quotes the placeholder shows the value on screen, but the page never holds it
    await p.evaluate(() => window.addReply('Rotate <OPENAI_KEY_1> today; keep <UNKNOWN_KEY_9> as is.'));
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
    assert.ok(replyText.includes('<OPENAI_KEY_1>') && replyText.includes('<UNKNOWN_KEY_9>'), `${url}: the page keeps the placeholders`);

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
    assert.ok(picked[0].text.includes('<OPENAI_KEY_1>') && !picked[0].text.includes(SECRET), `${url}: the attached .env is masked`);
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
    assert.ok(picked.name === 'app.env' && !picked.text.includes(SECRET) && picked.text.includes('<OPENAI_KEY_1>'), `${url}: a dropped file is masked`);
    await p.getByRole('button', { name: 'Dismiss' }).click();

    // the page's own nodes are never replaced, so a framework can remove them; split placeholders are revealed too
    await p.evaluate(() => window.addOwnedReply());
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
    console.log(`✓ ${url}: masked on paste, revealed locally, copied with real values, files masked, Paste original restores`);
    await p.close();
  }

  // Pro: a verified key applies company domains (the content script relays the check through the worker)
  await options.getByLabel('Company domains, one per line').fill('corp.example');
  await options.getByLabel('Company domains, one per line').blur();
  await options.getByLabel('Gumroad licence key').fill('TESTKEY-1234-ABCD-5678');
  await options.getByRole('button', { name: 'Activate' }).click();
  await options.getByText('PasteShield Pro is active').waitFor({ timeout: 5000 });
  const pro = await context.newPage();
  await pro.goto('https://claude.ai/new');
  await pro.waitForTimeout(800);
  await pasteFromClipboard(pro, 'see https://build.corp.example/jobs');
  await pro.waitForFunction(() => document.querySelector('[data-editor]').textContent.includes('<COMPANY_DOMAIN_1>'), null, { timeout: 5000 });
  assert.ok(gumroadCalls >= 2, 'options page and content script each checked the key');
  console.log('✓ Pro key activates; company domains are masked in the chat');
  await pro.close();

  assert.deepEqual(errors, [], 'no page errors');
  console.log('✓ e2e passed');
} finally {
  if (context) await context.close();
  fs.rmSync(userDataDir, { recursive: true, force: true });
}
