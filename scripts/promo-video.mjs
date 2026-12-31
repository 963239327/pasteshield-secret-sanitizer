#!/usr/bin/env node
/**
 * The #125 promo videos: a 16:9 demo, a 9:16 Short and two silent GIFs, filmed from the real extensions.
 *  - Browser: dist/browser/chromium unpacked in muted headless Chromium on a local demo chat page, served at a supported
 *    chat URL (Playwright routes; every DNS lookup is blocked, so no request leaves the machine; every key is fake).
 *    "What the AI receives" is a canvas drawing of the text the page sent, so the extension's local reveal, which paints
 *    the real values over any placeholder in page text, cannot cover it.
 *  - Editor: the released .vsix in a real VS Code workbench (code-server on 127.0.0.1, scratch HOME, telemetry off).
 * The narration comes from scripts/promo/tts.py, which writes <out>/voice.json (the Short is one passage: its lines follow
 * each other without a gap, so the scenes change in the pauses). Writes <out>/final/: <cut>.mp4 with its
 * captions burned in and as .srt and .vtt, a poster frame, browser.gif, editor.gif, and for the media gate (D-030) full-size
 * frames and a contact sheet of each file. A video goes public only after the owner's yes on a decision issue.
 * --captions=zh films the same voice with the Chinese captions of narration.json and Chinese title cards, as <cut>.zh.*.
 *
 *   FFMPEG=<ffmpeg with libx264> ~/.cache/oog-wt/heavy.sh node scripts/promo-video.mjs --out=<dir>
 *     --code-server=<dir with bin/code-server> --vsix=<released .vsix> [--only=<cut>] [--captions=zh] [--reuse=page,editor] [--gifs]
 * --reuse keeps the takes of an earlier run in the same --out: with both, only the rendering runs again (--gifs: the GIFs).
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { build, ROOT } from './pack-browser.mjs';

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').slice(name.length + 3);
const OUT = path.resolve(arg('out') || path.join(os.tmpdir(), 'pasteshield-promo'));
const FINAL = path.join(OUT, 'final');
const LANG = arg('captions') || 'en';
const TAG = LANG === 'en' ? '' : `.${LANG}`;
const CAPTIONS = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'promo', 'narration.json'), 'utf8')).captions[LANG]; // none for the spoken language
const CAP_H = 92; // the caption band of the 16:9 cut, in CSS px
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const wait = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

// fake values, split so secret scanners do not flag this file
const KEY = 'sk-proj-' + 'q7Hd2Lx9Vb4Nc8Tw3Kz6Rm1Pf5Yg0Js' + 'Ae7Ui2Oy9Bt4Wn';
const GH = 'ghp_' + 'R7tK2mQ9xV4bN8cL1zH6' + 'wP3yJ5dF0sG2aE9u';
const DB = 'postgres://billing:' + 'Tr0ub4dor-77' + '@db.internal.example:5432/billing';
const TYPED = 'sk-proj-' + 'Lm4Rt8Zx2Qw6Ev1By5' + 'Nu9Ki3Oj7Ph0Gc4Fd8Sa2';
const RAW = [KEY, GH, 'Tr0ub4dor', TYPED];
const ENV = `OPENAI_API_KEY=${KEY}\nGITHUB_TOKEN=${GH}\nDATABASE_URL=${DB}\nPORT=8080\n`;
const PLACEHOLDER = /<[A-Z][A-Z0-9_]*_\d+>/g;

/** Everything a film writes on the screen besides its captions; the extensions' own words stay as they ship. */
const T = {
  en: {
    lang: 'en', hook: 'Pasting code into ChatGPT?<br><span class="red">Your API keys go with it.</span>', tallHook: 'Stop pasting your <span class="red">API keys</span> into ChatGPT',
    brand: 'AI chat', chat: 'New chat', older: ['Webhook retries', 'Refactor the cron job'], fake: 'Demo page. Every key in this video is fake.', ask: 'Message the AI…',
    wire: 'What the AI receives', wireNote: 'The text this page sent, drawn as it is.', wireEmpty: 'Nothing sent yet', copy: 'Copy code', copied: 'Copied',
    sites: 'Works where you already chat', tagline: 'Masks secrets before AI sees them', free: 'Free · on your computer · no telemetry',
    question: 'Why does the billing service get a 401? My config:', tallQuestion: 'Why the 401? My config:', answer: 'A 401 means the client sent no key. Pass it in:', typed: 'Is this staging key still valid? ',
    keys: { paste: 'Paste', enter: 'Enter', sanitize: 'Copy sanitized', restore: 'Restore' }
  },
  zh: {
    lang: 'zh-CN', hook: '把代码粘贴进 ChatGPT？<br><span class="red">API 密钥也跟着发出去了</span>', tallHook: '别再把 <span class="red">API 密钥</span><br>粘贴进 ChatGPT',
    brand: 'AI 聊天', chat: '新对话', older: ['Webhook 重试', '重构定时任务'], fake: '演示页面，视频里的密钥都是假的。', ask: '给 AI 发消息…',
    wire: 'AI 收到的内容', wireNote: '这个页面发出的文字，原样画出来。', wireEmpty: '还没有发送', copy: '复制代码', copied: '已复制',
    sites: '你常用的 AI 网站，都能用', tagline: '密钥先打码，再给 AI 看', free: '免费 · 在本机运行 · 无遥测',
    question: '计费服务为什么报 401？我的配置：', tallQuestion: '为什么报 401？配置：', answer: '401 说明客户端没带密钥，把它传进去：', typed: '这个测试密钥还能用吗？ ',
    keys: { paste: '粘贴', enter: '回车 Enter', sanitize: '脱敏复制', restore: '还原' }
  }
}[LANG];

const CUTS = {
  'demo-16x9': { css: [1280, 720], dpr: 1.5, tall: false },
  'short-9x16': { css: [540, 960], dpr: 2, tall: true }
};

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, ...opts });
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} ${args.slice(0, 6).join(' ')} failed: ${(r.stderr || r.error || '').toString().slice(-1800)}`);
  return r.stdout;
};
const ffmpeg = (...args) => run(FFMPEG, ['-y', '-v', 'error', ...args]);

/** When the narrator says the first word matching `re`, in seconds from the start of the line. */
function spokenAt(line, re, fallback) {
  const hit = line.words.find(([w]) => re.test(w));
  return hit ? hit[1] : line.seconds * fallback;
}

/**
 * Caption chunks: whole sentences, long ones split near their middle at a comma or a space, timed by the heard words.
 * A translation has one caption per spoken sentence.
 */
function captionParts({ text, seconds, words }, max, translated) {
  const chunks = [], sentences = text.split(/(?<=[.?!])\s+/);
  if (translated && translated.length !== sentences.length) throw new Error(`${translated.length} captions for ${sentences.length} sentences: ${text}`);
  for (const sentence of sentences) {
    let rest = sentence;
    if (translated) { chunks.push(sentence); continue; }
    for (let left = Math.ceil(sentence.length / max); left > 1; left--) {
      const goal = rest.length / left;
      let cut = -1;
      for (let i = 1; i < rest.length; i++) {
        if (rest[i] !== ' ' || i > max) continue;
        const cost = Math.abs(i - goal) - (rest[i - 1] === ',' ? 14 : 0);
        if (cut < 0 || cost < Math.abs(cut - goal) - (rest[cut - 1] === ',' ? 14 : 0)) cut = i;
      }
      chunks.push(rest.slice(0, cut));
      rest = rest.slice(cut + 1);
    }
    chunks.push(rest);
  }
  const total = text.split(/\s+/).length;
  let before = 0;
  const parts = chunks.map((chunk, i) => {
    const at = before === 0 ? Math.max(0, words[0][1] - 0.12) : words[Math.min(words.length - 1, Math.round(before * words.length / total))][1];
    before += chunk.split(/\s+/).length;
    return { text: translated ? translated[i] : chunk, at };
  });
  return parts.map((p, i) => ({ ...p, end: i + 1 < parts.length ? parts[i + 1].at : seconds + 0.2 }));
}

const icon = 'data:image/png;base64,' + fs.readFileSync(path.join(ROOT, 'assets', 'icon-512.png')).toString('base64');
const capCss = (tall) => `position:fixed;left:0;right:0;bottom:${tall ? 170 : 0}px;height:${tall ? 150 : CAP_H}px;display:flex;align-items:center;` +
  `justify-content:center;padding:0 ${tall ? 26 : 60}px;box-sizing:border-box;text-align:center;font:650 ${tall ? 27 : 28}px/1.3 -apple-system,"SF Pro Text","Helvetica Neue",Arial,sans-serif;` +
  'color:#fff;text-wrap:balance;transition:background .4s;z-index:2147483000';
const BAND = '#060912';
const keyCss = 'position:fixed;padding:9px 16px;border-radius:10px;background:#f8fafc;color:#0b1020;font:700 20px/1 -apple-system,"SF Pro Text",Arial,sans-serif;' +
  'box-shadow:0 5px 0 #94a3b8,0 10px 30px #0009;opacity:0;transition:opacity .15s;z-index:2147483647;white-space:nowrap;transform:translateX(-50%)';
const ptrCss = 'position:fixed;left:0;top:0;width:30px;height:30px;transition:transform .6s cubic-bezier(.3,.7,.3,1),opacity .2s;z-index:2147483647;pointer-events:none;filter:drop-shadow(0 3px 4px #000a);opacity:0';

/** Captions, key labels and the pointer, drawn on the filmed page (built without innerHTML: VS Code enforces Trusted Types). */
function stage({ cap, key, ptr, band, now, lang }) {
  const make = (id, css, tag = 'div') => { const el = document.createElement(tag); el.id = id; el.lang = lang; el.style.cssText = css; document.body.appendChild(el); return el; };
  const capEl = make('film-cap', cap), keyEl = make('film-key', key);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.style.cssText = ptr;
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [k, v] of Object.entries({ d: 'M3 2l7.5 19 2.6-7.9L21 10.6z', fill: '#fff', stroke: '#0b1020', 'stroke-width': '1.4', 'stroke-linejoin': 'round' })) p.setAttribute(k, v);
  svg.appendChild(p); document.body.appendChild(svg);
  svg.style.transform = `translate(${innerWidth * 0.62}px,${innerHeight * 0.5}px)`;
  window.band = () => { capEl.style.background = band; };
  if (now) window.band();
  window.cap = (t) => { capEl.textContent = t.replace(/VS Code/g, 'VS\u00a0Code'); if (t) window.band(); };
  window.pointTo = (x, y) => { svg.style.transform = `translate(${x}px,${y}px)`; svg.style.opacity = 1; };
  window.hidePointer = () => { svg.style.opacity = 0; };
  window.keycap = (text, x, y) => { keyEl.textContent = text; keyEl.style.left = x + 'px'; keyEl.style.top = y + 'px'; keyEl.style.opacity = 1; setTimeout(() => { keyEl.style.opacity = 0; }, 1000); };
}

function pageHtml(tall) {
  const names = ['ChatGPT', 'Claude', 'Gemini', 'Microsoft Copilot', 'Perplexity', 'DeepSeek', 'Grok', 'Le Chat'];
  const dots = '<span class="dot" style="background:#ef4444"></span><span class="dot" style="background:#f59e0b"></span><span class="dot" style="background:#22c55e"></span>';
  const file = `<div class="editor"><div class="tabbar">${dots}&nbsp; billing-service / .env</div><div class="code mono"></div></div>`;
  return `<!doctype html><html lang="${T.lang}" style="background:#0b1020"><head><meta charset="utf-8"><title>PasteShield demo</title><style>
:root{--bg:#0b1020;--panel:#11182b;--line:#24304d;--text:#e8edf7;--muted:#95a2bf;--red:#f87171}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--bg);color:var(--text);font:16px/1.45 -apple-system,"SF Pro Text","Helvetica Neue",Arial,sans-serif;overflow:hidden}
.mono{font-family:"SF Mono",Menlo,Monaco,monospace}
.view{position:absolute;left:0;right:0;top:0;bottom:${tall ? 320 : CAP_H}px;display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .4s ease;pointer-events:none}
.view.on{opacity:1;pointer-events:auto}
${tall ? '#v-hook{bottom:150px}' : ''}
.hook{text-align:center;padding:0 ${tall ? 20 : 40}px}
.hook h1{font-size:${tall ? 50 : 62}px;line-height:1.12;margin:0 0 ${tall ? 26 : 26}px;font-weight:800;letter-spacing:-.02em}
.red{color:var(--red)}
.logo{display:inline-flex;align-items:center;gap:12px;font-size:26px;font-weight:700;color:#cfe9db}
.logo img{width:52px;height:52px;border-radius:12px}
.editor{width:${tall ? 500 : 1080}px;background:var(--panel);border:1px solid var(--line);border-radius:14px;overflow:hidden;box-shadow:0 20px 60px #0008;text-align:left}
.tabbar{display:flex;gap:8px;align-items:center;padding:10px 14px;border-bottom:1px solid var(--line);color:var(--muted);font-size:15px}
.dot{width:12px;height:12px;border-radius:50%;display:inline-block}
.code{padding:${tall ? '14px 16px' : '22px 26px'};font-size:${tall ? 17 : 20}px;line-height:${tall ? 1.75 : 2};white-space:pre-wrap;word-break:break-all}
.k{color:#93c5fd}.v{color:#fde68a}
.secret{color:#fecaca;background:#7f1d1d55;border-radius:5px;padding:2px 4px;transition:background .25s,box-shadow .25s}
.secret.hot{background:#b91c1c;color:#fff;box-shadow:0 0 0 2px #f87171}
.app{position:absolute;inset:0;display:flex;flex-direction:${tall ? 'column' : 'row'}}
.side{width:170px;background:#0d1424;border-right:1px solid var(--line);padding:16px 12px;display:${tall ? 'none' : 'block'};position:relative}
.side .brand{font-weight:700;margin:4px 8px 16px}
.side .item{padding:8px 10px;border-radius:8px;color:var(--muted);font-size:14px}
.side .item.on{background:#1b2540;color:var(--text)}
.side .tag{position:absolute;bottom:16px;left:20px;right:12px;font-size:12.5px;color:#8a97b5}
.main{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0;position:relative}
.top{height:46px;display:${tall ? 'none' : 'flex'};align-items:center;padding:0 20px;border-bottom:1px solid var(--line);font-weight:600;flex:none}
.thread{flex:1;min-height:0;overflow:hidden;padding:14px ${tall ? 14 : 24}px ${tall ? 14 : 116}px;display:flex;flex-direction:column;gap:12px;justify-content:flex-end}
.bubble{padding:10px 14px;border-radius:14px;font-size:${tall ? 17 : 15.5}px;white-space:pre-wrap;word-break:break-word;flex:none}
.me{align-self:flex-end;background:#1d2a4a;max-width:86%}
.ai{align-self:stretch;border:1px solid var(--line)${tall ? ';padding:10px 0 0;overflow:hidden' : ''}}
${tall ? '.ai>div:first-child{padding:0 14px}' : ''}
.ai .block{position:relative;margin-top:8px;background:#070b16;border-radius:8px}
.ai pre{margin:0;padding:${tall ? '34px 12px 12px' : '34px 14px 12px'};font:${tall ? 15 : 14}px/1.7 "SF Mono",Menlo,monospace;white-space:pre-wrap;word-break:break-all}
.copy{position:absolute;right:8px;top:6px;border:1px solid #2c3a5e;border-radius:7px;background:#141d33;color:#cbd5e1;font:600 13px/1 -apple-system,Arial;padding:6px 10px}
.composer-wrap{margin:0 ${tall ? 12 : 24}px ${tall ? 10 : 16}px;display:flex;align-items:flex-end;gap:10px;background:#141d33;border:1px solid #2c3a5e;border-radius:16px;padding:10px 10px 10px 16px;flex:none}
.composer{flex:1;min-height:28px;outline:none;font-size:${tall ? 17 : 15.5}px;white-space:pre-wrap;word-break:break-all}
.composer:empty::before{content:'${T.ask}';color:#8a97b5}
.composer p{margin:0;font-family:"SF Mono",Menlo,monospace;font-size:${tall ? 17 : 15}px}
#send{width:38px;height:38px;border-radius:50%;border:0;background:#e8edf7;color:#0b1020;font-size:18px;font-weight:800;flex:none}
.inspect{${tall ? 'order:-1;border-bottom:1px solid var(--line);padding:12px 14px 14px' : 'width:350px;border-left:1px solid var(--line);padding:16px'};background:#0a1a18;display:flex;flex-direction:column;gap:10px;flex:none}
.inspect h2{margin:0;font-size:${tall ? 17 : 18}px;color:#86efac;display:flex;gap:8px;align-items:center}
.inspect canvas{width:${tall ? 512 : 318}px;height:${tall ? 142 : 250}px;background:#04120f;border-radius:10px;border:1px solid #14532d}
.inspect p{margin:0;color:#8fb3a5;font-size:14px;display:${tall ? 'none' : 'block'}}
.chips{display:flex;gap:12px;justify-content:center;flex-wrap:wrap}
.chip{padding:9px 18px;border-radius:999px;border:1px solid #2c3a5e;background:#121a2e;font-weight:650;font-size:${tall ? 18 : 22}px}
.chip.g{border-color:#166534;background:#052e1a;color:#bbf7d0}
.end{text-align:center}
.end img{width:${tall ? 120 : 128}px;height:${tall ? 120 : 128}px;border-radius:28px;box-shadow:0 18px 60px #22c55e33}
.end h2{font-size:${tall ? 50 : 58}px;margin:16px 0 4px;letter-spacing:-.02em}
.end .sub{font-size:${tall ? 22 : 26}px;color:#cbd5e1}
.end .by{margin-top:22px;font-size:${tall ? 19 : 20}px;color:#95a2bf}
</style></head><body>
<section id="v-hook" class="view"><div class="hook">${tall
    ? `<h1>${T.tallHook}</h1>${file}`
    : `<h1>${T.hook}</h1><div class="logo"><img src="${icon}" alt="">PasteShield</div>`}</div></section>
<section id="v-env" class="view">${tall ? '' : file}</section>
<section id="v-chat" class="view"><div class="app">
  <aside class="side"><div class="brand">${T.brand}</div><div class="item on">${T.chat}</div>${T.older.map((t) => `<div class="item">${t}</div>`).join('')}<div class="tag">${T.fake}</div></aside>
  <main class="main"><div class="top">${T.chat}</div><div id="replies" class="thread"></div>
    <div class="composer-wrap"><div id="prompt-textarea" class="ProseMirror composer" contenteditable="true" aria-label="Message" data-editor></div><button id="send" aria-label="Send">↑</button></div></main>
  <aside class="inspect"><h2>${T.wire}</h2><canvas id="wire"></canvas><p>${T.wireNote}</p></aside>
</div></section>
<section id="v-sites" class="view"><div class="end"><div class="sub" style="font-size:34px;font-weight:700;color:#fff;margin-bottom:30px">${T.sites}</div>
<div class="chips" style="max-width:860px">${names.map((n) => `<span class="chip">${n}</span>`).join('')}</div></div></section>
<section id="v-end" class="view"><div class="end"><img src="${icon}" alt=""><h2>PasteShield</h2><div class="sub">${T.tagline}</div>
<div class="chips" style="margin-top:24px"><span class="chip">Chrome</span><span class="chip">Edge</span><span class="chip">VS Code</span></div>
<div class="chips" style="margin-top:14px"><span class="chip g">${T.free}</span></div><div class="by">by CraftLeaf Studio</div></div></section>
<script>
  window.show = (id) => document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === 'v-' + id));
  window.renderEnv = (env) => document.querySelectorAll('.code').forEach((code) => {
    for (const line of env.trim().split('\\n')) {
      const i = line.indexOf('='); const div = document.createElement('div');
      const k = document.createElement('span'); k.className = 'k'; k.textContent = line.slice(0, i);
      const v = document.createElement('span'); v.className = line.startsWith('PORT') ? 'v' : 'secret'; v.textContent = line.slice(i + 1);
      div.append(k, '=', v); code.appendChild(div);
    }
  });
  window.heat = (n) => document.querySelectorAll('.secret').forEach((s, i) => s.classList.toggle('hot', i === n || n === 'all'));
  // canvas text wrapped at words, placeholders on green
  window.drawWire = (text) => {
    const c = document.getElementById('wire'); const s = devicePixelRatio; c.width = c.clientWidth * s; c.height = c.clientHeight * s;
    const ctx = c.getContext('2d'); ctx.scale(s, s); ctx.font = '${tall ? 16.5 : 14}px "SF Mono", Menlo, monospace';
    const right = c.clientWidth - 12, lh = ${tall ? 24.5 : 23}; let y = ${tall ? 27 : 28};
    if (!text) { ctx.fillStyle = '#6b9080'; ctx.fillText('${T.wireEmpty}', 14, y); return; }
    for (const line of text.split('\\n')) {
      let x = 14;
      for (const part of line.match(/<[A-Z][A-Z0-9_]*_\\d+>|[^\\s<]+\\s*|\\s+|</g) || []) {
        const ph = /^<[A-Z]/.test(part), w = ctx.measureText(part).width;
        if (x > 14 && x + ctx.measureText(part.trimEnd()).width > right) { x = 14; y += lh; }
        if (ph) { ctx.fillStyle = '#14532d'; ctx.fillRect(x - 2, y - lh * 0.72, w + 4, lh * 0.94); }
        ctx.fillStyle = ph ? '#bbf7d0' : '#d5e5de'; ctx.fillText(part, x, y); x += w;
      }
      y += lh;
    }
  };
  // the chat: an editor that handles its own paste like ProseMirror, sends on Enter and on Send, and has a Copy button
  const editor = document.querySelector('[data-editor]');
  editor.addEventListener('paste', (e) => {
    e.preventDefault();
    const sel = getSelection(); if (sel.rangeCount && !sel.isCollapsed) sel.deleteFromDocument();
    for (const line of e.clipboardData.getData('text/plain').split('\\n')) { if (!line) continue; const p = document.createElement('p'); p.textContent = line; editor.appendChild(p); }
    getSelection().selectAllChildren(editor); getSelection().collapseToEnd();
  });
  const replies = document.getElementById('replies');
  window.sent = [];
  const send = () => {
    const text = [...editor.childNodes].map((n) => n.textContent).filter((t) => t.trim()).join('\\n'); if (!text) return;
    window.sent.push(text); window.drawWire(text);
    const b = document.createElement('div'); b.className = 'bubble me'; b.textContent = text; replies.appendChild(b);
    editor.textContent = '';
  };
  editor.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  document.getElementById('send').addEventListener('click', send);
  window.reply = (intro, code) => {
    const b = document.createElement('div'); b.className = 'bubble ai'; const p = document.createElement('div'); const block = document.createElement('div'); block.className = 'block';
    const pre = document.createElement('pre'); const copy = document.createElement('button'); copy.className = 'copy'; copy.textContent = '${T.copy}';
    copy.addEventListener('click', () => navigator.clipboard.writeText(pre.textContent).then(() => { copy.textContent = '${T.copied}'; }));
    block.append(pre, copy); b.append(p, block); replies.appendChild(b);
    let i = 0;
    const step = () => { i += 5; p.textContent = intro.slice(0, i); pre.textContent = code.slice(0, Math.max(0, i - intro.length)); if (i < intro.length + code.length) setTimeout(step, 26); };
    step();
  };
  window.clearChat = () => { replies.textContent = ''; editor.textContent = ''; };
  window.dismissNotice = () => {
    const host = document.querySelector('pasteshield-notice'); if (!host || !host.shadowRoot) return;
    for (const b of host.shadowRoot.querySelectorAll('button')) if (b.textContent === 'Dismiss') b.click();
  };
</script></body></html>`;
}

/** Width and height of a JPEG. */
function jpegSize(file) {
  const b = fs.readFileSync(file);
  for (let i = 2; i < b.length - 9;) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xc2) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += 2 + b.readUInt16BE(i + 2);
  }
  return [0, 0];
}

/** Chromium in new headless mode with a real device scale, so screencast frames are physical pixels. */
async function openBrowser({ css, dpr }, extDir) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pasteshield-promo-profile-'));
  const context = await chromium.launchPersistentContext(profile, {
    headless: false, viewport: null, colorScheme: 'dark', permissions: ['clipboard-read', 'clipboard-write'],
    args: ['--headless=new', '--mute-audio', '--hide-scrollbars', `--window-size=${css[0]},${css[1] + 87}`, `--force-device-scale-factor=${dpr}`,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', ...(extDir ? [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`] : [])]
  });
  return { context, close: async () => { await context.close(); fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } };
}

/** Sizes the window until the page is exactly the cut's size. */
async function fit(page, [w, h]) {
  const cdp = await page.context().newCDPSession(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  for (let i = 0; i < 6; i++) {
    const { cssLayoutViewport: v } = await cdp.send('Page.getLayoutMetrics');
    if (v.clientWidth === w && v.clientHeight === h) { await cdp.detach(); return; }
    const { bounds } = await cdp.send('Browser.getWindowBounds', { windowId });
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: bounds.width + w - v.clientWidth, height: bounds.height + h - v.clientHeight } });
    await wait(300);
  }
  throw new Error(`the page cannot be sized to ${w}x${h}`);
}

/** One take: a CDP screencast with the narration and captions placed on its clock. */
async function cast(page, cut, name, voice) {
  const { css, dpr, tall } = CUTS[cut];
  await fit(page, css);
  const dir = path.join(OUT, 'takes', `${cut}-${name}${TAG}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const take = { name, frames: [], placed: [], captions: [], marks: {} };
  const cdp = await page.context().newCDPSession(page);
  let t0 = Date.now() / 1000;
  const now = () => Date.now() / 1000 - t0;
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = path.join(dir, `f${String(take.frames.length).padStart(5, '0')}.jpg`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    take.frames.push({ file, t: metadata.timestamp - t0 });
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 96, maxWidth: Math.round(css[0] * dpr), maxHeight: Math.round(css[1] * dpr), everyNthFrame: 1 });
  await wait(250);
  return {
    now,
    mark: (id) => { take.marks[id] = now(); },
    /** Starts a line and its captions. */
    say: async (id) => {
      const line = voice[id]; const at = now();
      take.placed.push({ id, wav: line.wav, at });
      const parts = captionParts(line, tall ? 60 : 76, CAPTIONS?.[cut][id]);
      for (const c of parts) take.captions.push({ text: c.text, from: at + c.at, to: at + c.end });
      await page.evaluate((list) => { for (const c of list) setTimeout(() => window.cap(c.text), c.at * 1000); }, parts);
      return {
        word: (re, fallback, shift = 0) => wait((at + spokenAt(line, re, fallback) + shift - now()) * 1000),
        done: (extra = 0) => wait((at + line.seconds + extra - now()) * 1000)
      };
    },
    stop: async () => {
      take.end = now();
      await cdp.send('Page.stopScreencast');
      await wait(200);
      await cdp.detach();
      take.frames = take.frames.filter((f) => f.t < take.end);
      if (!take.frames.length) throw new Error(`${name}: no frames`);
      take.frames[0].t = 0;
      const [fw, fh] = jpegSize(take.frames[0].file);
      console.log(`${cut}/${name}: ${take.frames.length} frames at ${fw}x${fh}, ${take.end.toFixed(1)} s, marks ${JSON.stringify(Object.fromEntries(Object.entries(take.marks).map(([k, v]) => [k, +v.toFixed(1)])))}`);
      if (fw !== Math.round(css[0] * dpr) || fh !== Math.round(css[1] * dpr)) console.log(`WARNING ${name}: frames are not ${css[0] * dpr}x${css[1] * dpr}`);
      return take;
    }
  };
}

const noRaw = (text, where) => { const hit = RAW.filter((s) => text.includes(s)); if (hit.length) throw new Error(`${hit.length} fake secret(s) reached ${where}`); };

async function filmPage(cut, voice, extDir) {
  const { css, tall } = CUTS[cut];
  const { context, close } = await openBrowser(CUTS[cut], extDir);
  const errors = [];
  try {
    await context.route(/^https:\/\/chatgpt\.com\//, (route) => route.fulfill({ contentType: 'text/html', body: pageHtml(tall) }));
    const welcome = (p) => p.url().startsWith('chrome-extension://');
    if (!context.serviceWorkers().length) await context.waitForEvent('serviceworker', { timeout: 15000 });
    if (!context.pages().some(welcome)) await context.waitForEvent('page', { predicate: welcome, timeout: 6000 }).catch(() => {});
    await wait(800);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('https://chatgpt.com/');
    // the welcome page opens on install: close it so the filmed tab has the focus
    for (const p of context.pages()) if (p !== page) await p.close();
    await page.bringToFront();
    await fit(page, css);
    await page.evaluate(stage, { cap: capCss(tall), key: keyCss, ptr: ptrCss, band: tall ? 'transparent' : BAND, lang: T.lang });
    await page.evaluate((env) => { window.renderEnv(env); window.drawWire(''); window.show('hook'); }, ENV);
    await wait(700);

    const editor = page.locator('[data-editor]');
    const point = async (sel, dx = 0.5, dy = 0.5) => {
      const b = await page.locator(sel).last().boundingBox();
      if (!b) throw new Error(`no box for ${sel}`);
      const at = [b.x + b.width * dx, b.y + b.height * dy];
      if (at[0] < 0 || at[1] < 0 || at[0] > css[0] || at[1] > css[1]) throw new Error(`${sel} is off screen`);
      await page.evaluate(([x, y]) => window.pointTo(x, y), at);
      return at;
    };
    const click = async (sel, dx, dy) => { const at = await point(sel, dx, dy); await wait(620); await page.mouse.click(...at); };
    const keycap = async (text) => { const b = await editor.boundingBox(); await page.evaluate(([t, x, y]) => window.keycap(t, x, y), [text, tall ? css[0] / 2 : b.x + 170, tall ? 240 : 150]); };
    const leaveChat = async () => { await page.evaluate(() => { window.dismissNotice(); window.clearChat(); window.hidePointer(); }); await wait(380); };

    let c = await cast(page, cut, 'page', voice);
    await wait(300);
    let line = await c.say('hook');
    if (tall) { await line.word(/api/i, 0.5); await page.evaluate(() => window.heat('all')); }
    await line.done(tall ? 0 : 0.3);

    if (voice.env) {
      await page.evaluate(() => { window.cap(''); window.show('env'); }); await wait(350);
      line = await c.say('env');
      await line.word(/open/i, 0.2); await page.evaluate(() => window.heat(0));
      await line.word(/git/i, 0.32); await page.evaluate(() => window.heat(1));
      await line.word(/database/i, 0.42); await page.evaluate(() => window.heat(2));
      await line.word(/paste/i, 0.6); await page.evaluate(() => window.heat(-1));
      await line.word(/three/i, 0.8); await page.evaluate(() => window.heat('all'));
      c.mark('flagged');
      await line.done(0.35);
    }

    // paste: the question is typed first, then the .env goes in
    await page.evaluate(() => { window.cap(''); window.show('chat'); }); if (!tall) await wait(350);
    line = await c.say('paste');
    await click('[data-editor]', 0.3, 0.5);
    await page.keyboard.type(tall ? T.tallQuestion : T.question, { delay: 12 });
    await page.evaluate((t) => navigator.clipboard.writeText(t), ENV);
    await line.word(tall ? /paste/i : /turn/i, 0.35, tall ? -0.2 : -0.1);
    await keycap(`${T.keys.paste}  ⌘V / Ctrl+V`); await wait(260);
    c.mark('paste');
    await page.keyboard.press('ControlOrMeta+V');
    await page.waitForFunction(() => document.querySelector('[data-editor]').textContent.match(/<OPENAI_KEY_\d{6}>/), null, { timeout: 5000 });
    c.mark('masked');
    const held = await editor.innerText();
    noRaw(held, 'the chat input');
    await wait(500);
    await point('[data-editor]', 0.72, 0.6);
    await line.done(tall ? 0 : 0.7);

    // send, answer, reveal, copy
    line = await c.say('reply');
    c.mark('send');
    await click('#send');
    await page.evaluate(() => window.dismissNotice());
    await wait(150);
    noRaw(await page.evaluate(() => window.sent.join('\n')), 'the sent message');
    await line.word(/answer/i, 0.25);
    const tokens = held.match(PLACEHOLDER);
    const pick = (start) => tokens.find((t) => t.startsWith(start));
    await page.evaluate(([k, d, intro]) => window.reply(intro, `client = OpenAI(api_key="${k}")\ndb = connect("${d}")`), [pick('<OPENAI'), pick('<DB'), T.answer]);
    await wait(1500);
    await point('.ai pre', 0.62, 0.93);
    c.mark('answered');
    if (!tall) {
      await line.word(/copy/i, 0.7, -0.35);
      await click('.copy');
      await wait(400);
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      console.log(`copied code holds the real values: ${copied.includes(KEY) && copied.includes(DB) && !PLACEHOLDER.test(copied)}`);
      PLACEHOLDER.lastIndex = 0;
      c.mark('copied');
    }
    await line.done(tall ? 0 : 0.9);

    if (voice.typed) {
      await page.evaluate(() => { window.dismissNotice(); window.cap(''); });
      await click('[data-editor]', 0.3, 0.5);
      line = await c.say('typed');
      const n = await page.evaluate(() => window.sent.length);
      await page.keyboard.type(T.typed + TYPED, { delay: 7 });
      await line.word(/enter/i, 0.4);
      await keycap(T.keys.enter); await wait(120);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => /<OPENAI_KEY_\d+>/.test(document.querySelector('[data-editor]').textContent), null, { timeout: 5000 });
      if (await page.evaluate(() => window.sent.length) !== n) throw new Error('the first Enter sent the message');
      await point('#wire', 0.5, 0.5);
      await line.word(/again/i, 0.75, 0.1);
      await keycap(T.keys.enter); await wait(120);
      await page.keyboard.press('Enter');
      await wait(300);
      const sent = await page.evaluate(() => window.sent);
      if (sent.length !== n + 1) throw new Error('the second Enter did not send the message');
      noRaw(sent.join('\n'), 'the sent message');
      await page.evaluate(() => window.dismissNotice());
      c.mark('typed');
      await line.done(1.1);
    }

    await page.evaluate(() => window.cap(''));
    if (tall) line = await c.say('end');
    await leaveChat();
    const takes = [];
    if (voice.sites) {
      await page.evaluate(() => window.show('sites')); await wait(350);
      line = await c.say('sites'); await line.done(0.35);
      await page.evaluate(() => { window.cap(''); window.show('none'); }); await wait(450);
      takes.push(await c.stop());
      c = await cast(page, cut, 'end', voice);
    }
    await page.evaluate(() => window.show('end'));
    if (!tall) { await wait(400); line = await c.say('end'); }
    await line.done(1.6);
    takes.push(await c.stop());
    if (errors.length) console.log('PAGE ERRORS: ' + errors.join('; '));
    return takes;
  } catch (err) {
    for (const p of context.pages()) await p.screenshot({ path: path.join(OUT, `failure-${cut}.png`) }).catch(() => {});
    throw err;
  } finally {
    await close();
  }
}

/** Copy Sanitized and Restore in VS Code, with the same .env and the same answer as the chat. */
async function filmEditor(cut, voice) {
  const { css } = CUTS[cut];
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pasteshield-promo-editor-'));
  const home = path.join(scratch, 'home'), userData = path.join(scratch, 'data'), exts = path.join(scratch, 'extensions'), work = path.join(scratch, 'billing-service');
  for (const d of [home, path.join(userData, 'User'), work]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(work, '.env'), ENV);
  fs.writeFileSync(path.join(work, 'ask-ai.md'), T.question + '\n\n');
  fs.writeFileSync(path.join(work, 'client.py'), '# The AI\'s answer\nfrom openai import OpenAI\n\nclient = OpenAI(api_key="<OPENAI_KEY_1>")\ndb = connect("<DB_URI_1>")\n');
  fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify({
    'workbench.colorTheme': 'Default Dark Modern', 'workbench.startupEditor': 'none', 'workbench.welcomePage.walkthroughs.openOnInstall': false, 'workbench.tips.enabled': false,
    'workbench.editor.enablePreview': false, 'workbench.layoutControl.enabled': false, 'workbench.editor.languageDetection': false, 'telemetry.telemetryLevel': 'off', 'update.mode': 'none',
    'extensions.autoCheckUpdates': false, 'extensions.ignoreRecommendations': true, 'security.workspace.trust.enabled': false, 'editor.minimap.enabled': false, 'editor.lightbulb.enabled': 'off',
    'editor.fontSize': 18, 'editor.lineHeight': 30, 'editor.wordWrap': 'on', 'editor.occurrencesHighlight': 'off', 'editor.selectionHighlight': false, 'editor.unicodeHighlight.ambiguousCharacters': false,
    'editor.pasteAs.showPasteSelector': 'never', 'breadcrumbs.enabled': false, 'files.autoSave': 'afterDelay', 'files.autoSaveDelay': 50, 'chat.disableAIFeatures': true, 'window.commandCenter': false, 'editor.padding.top': 14
  }, null, 1));
  const bin = path.join(path.resolve(arg('code-server')), 'bin', 'code-server');
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share') };
  delete env.NODE_OPTIONS;
  const common = ['--user-data-dir', userData, '--extensions-dir', exts, '--disable-telemetry', '--disable-update-check'];
  execFileSync(bin, [...common, '--install-extension', path.resolve(arg('vsix'))], { env, stdio: 'pipe' });
  const port = 20000 + Math.floor(Math.random() * 20000), base = `http://127.0.0.1:${port}`;
  const server = spawn(bin, [...common, '--auth', 'none', '--bind-addr', `127.0.0.1:${port}`, '--disable-workspace-trust', '--disable-getting-started-override', '--disable-proxy', '--ignore-last-opened'], { env, stdio: 'ignore' });
  for (let i = 0; ; i++) {
    try { if ((await fetch(base + '/healthz')).ok) break; } catch { /* not up yet */ }
    if (i > 120) throw new Error('code-server did not start');
    await wait(500);
  }
  const { context, close } = await openBrowser(CUTS[cut], null);
  try {
    const [page] = context.pages();
    await fit(page, css);
    // VS Code lays itself out to window.innerHeight: this leaves the bottom of the page to the captions
    await context.addInitScript((h) => { if (window === window.top) Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => h }); }, css[1] - CAP_H);
    await page.goto(`${base}/?folder=${encodeURIComponent(work)}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.locator('.monaco-workbench').waitFor({ timeout: 60000 });
    const status = page.locator('.statusbar-item', { hasText: 'PasteShield' }).first();
    await status.waitFor({ timeout: 60000 });

    const palette = async (text, row) => {
      await page.keyboard.press('F1');
      const input = page.locator('.quick-input-widget input');
      await input.waitFor();
      await input.fill(text);
      await page.locator('.quick-input-list .monaco-list-row', { hasText: row }).first().click({ timeout: 15000 });
      await page.locator('.quick-input-widget').waitFor({ state: 'hidden' });
      await wait(400);
    };
    const command = (title) => palette('>' + title, title);
    const pane = (i) => page.locator('.editor-group-container').nth(i).locator('.view-lines');
    const text = async (i) => (await pane(i).innerText()).replace(/\u00a0/g, ' ').replace(/\n/g, '');
    for (const [part, name] of [['sidebar', 'Primary Side Bar'], ['auxiliarybar', 'Secondary Side Bar'], ['panel', 'Panel']]) {
      if (await page.locator('.part.' + part).first().isVisible()) await command(`View: Toggle ${name} Visibility`);
    }
    await palette('.env', '.env');
    await palette('ask-ai.md', 'ask-ai.md');
    await command('View: Move Editor into Right Group');
    await command('Notifications: Clear All Notifications');
    await page.evaluate(stage, { cap: capCss(false), key: keyCss, ptr: ptrCss, band: BAND, now: true, lang: T.lang });
    await page.evaluate((h) => {
      const cover = document.createElement('div');
      cover.style.cssText = `position:fixed;left:0;right:0;top:0;height:${h}px;background:#0b1020;z-index:2147482000;transition:opacity .35s;pointer-events:none`;
      document.body.appendChild(cover);
      window.cover = (on) => { cover.style.opacity = on ? 1 : 0; };
    }, css[1] - CAP_H);
    const click = async (i, dx, dy) => {
      const b = await page.locator('.editor-group-container').nth(i).boundingBox();
      const at = [b.x + b.width * dx, b.y + b.height * dy];
      await page.evaluate(([x, y]) => window.pointTo(x, y), at); await wait(620); await page.mouse.click(...at);
    };
    const keycap = (t) => page.evaluate(([label, x, y]) => window.keycap(label, x, y), [t, css[0] / 2, css[1] - CAP_H - 190]);

    let c = await cast(page, cut, 'editor-copy', voice);
    await page.evaluate(() => window.cover(false));
    let line = await c.say('editor');
    await wait(250);
    c.mark('start');
    await click(0, 0.6, 0.72);
    await page.keyboard.press(MOD + '+A');
    await line.word(/shortcut/i, 0.45);
    await keycap(`${T.keys.sanitize}  ⌘⌥C / Ctrl+Alt+C`); await wait(200);
    c.mark('copy');
    await page.keyboard.press(MOD + '+Alt+C');
    await page.locator('.notification-toast', { hasText: 'Safe to paste into AI' }).waitFor({ timeout: 4000 }).catch(() => console.log('WARNING: no copy toast'));
    await click(1, 0.5, 0.72);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
    await keycap(`${T.keys.paste}  ⌘V / Ctrl+V`); await wait(200);
    await page.keyboard.press(MOD + '+V');
    c.mark('pasted');
    await wait(600);
    const masked = await text(1);
    noRaw(masked, 'the pasted copy');
    if ((masked.match(PLACEHOLDER) || []).length < 3) throw new Error('the pasted copy shows no placeholders: ' + masked);
    await line.done(0); await wait(1300);
    await page.evaluate(() => { window.cap(''); window.cover(true); window.hidePointer(); }); await wait(420);
    const takes = [await c.stop()];

    await command('Notifications: Clear All Notifications');
    await command('View: Close All Editors');
    await palette('client.py', 'client.py');
    c = await cast(page, cut, 'editor-restore', voice);
    await page.evaluate(() => window.cover(false));
    line = await c.say('restore');
    await wait(150);
    c.mark('start');
    await click(0, 0.6, 0.78);
    await page.keyboard.press(MOD + '+A');
    await line.word(/puts/i, 0.3);
    await keycap(`${T.keys.restore}  ⌘⌥R / Ctrl+Alt+R`); await wait(250);
    c.mark('restore');
    await page.keyboard.press(MOD + '+Alt+R');
    await page.locator('.notification-toast', { hasText: 'Restored' }).waitFor({ timeout: 4000 }).catch(() => console.log('WARNING: no restore toast'));
    await wait(350);
    const restored = await text(0);
    if (!restored.includes(KEY) || !restored.includes(DB) || PLACEHOLDER.test(restored)) throw new Error('restore did not bring the real values back: ' + restored);
    await click(0, 0.62, 0.42);
    await line.done(0); await wait(1500);
    await page.evaluate(() => { window.cap(''); window.cover(true); window.hidePointer(); }); await wait(420);
    takes.push(await c.stop());
    return takes;
  } catch (err) {
    for (const p of context.pages()) await p.screenshot({ path: path.join(OUT, 'failure-editor.png') }).catch(() => {});
    throw err;
  } finally {
    await close();
    const exited = new Promise((r) => server.once('exit', r));
    server.kill();
    await exited;
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

/** The takes on one clock. */
function join(takes) {
  const all = { frames: [], placed: [], captions: [], marks: {}, end: 0 };
  for (const t of takes) {
    const at = all.end;
    // a busy browser delivers screencast frames out of order: laid end to end like that, the picture fell 4.5 s behind the voice (#176)
    all.frames.push(...t.frames.toSorted((a, b) => a.t - b.t).map((f) => ({ file: f.file, t: f.t + at })));
    all.placed.push(...t.placed.map((p) => ({ ...p, at: p.at + at })));
    all.captions.push(...t.captions.map((c) => ({ text: c.text, from: c.from + at, to: c.to + at })));
    for (const [k, v] of Object.entries(t.marks)) all.marks[`${t.name}.${k}`] = v + at;
    all.end += t.end;
  }
  all.captions.forEach((c, i) => { if (all.captions[i + 1]) c.to = Math.min(c.to, all.captions[i + 1].from); });
  return all;
}

/** An ffconcat list of the frames between two times. */
function frameList(film, file, from = 0, to = film.end) {
  const lines = ['ffconcat version 1.0'];
  let last = null, shown = 0;
  film.frames.forEach((f, i) => {
    const start = Math.max(from, f.t), end = Math.min(to, i + 1 < film.frames.length ? film.frames[i + 1].t : film.end);
    if (end - start < 0.0005) return;
    shown += end - start;
    lines.push(`file '${f.file}'`, `duration ${(end - start).toFixed(4)}`);
    last = f.file;
  });
  if (Math.abs(shown - (to - from)) > 0.1) throw new Error(`the picture lasts ${shown.toFixed(2)} s, the sound ${(to - from).toFixed(2)} s`);
  lines.push(`file '${last}'`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return ['-f', 'concat', '-safe', '0', '-i', file];
}

const stamp = (s, mark) => {
  const ms = Math.max(0, Math.round(s * 1000)), p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}${mark}${p(ms % 1000, 3)}`;
};

function render(cut, film) {
  const { css, dpr } = CUTS[cut];
  const W = Math.round(css[0] * dpr), H = Math.round(css[1] * dpr);
  const inputs = frameList(film, path.join(OUT, `${cut}${TAG}.txt`));
  const filters = [`[0:v]fps=30,scale=${W}:${H}:flags=lanczos:in_range=pc:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p[v]`];
  film.placed.forEach((p, i) => { inputs.push('-i', p.wav); filters.push(`[${i + 1}:a]adelay=delays=${Math.round(p.at * 1000)}:all=1[a${i}]`); });
  filters.push(`${film.placed.map((_, i) => `[a${i}]`).join('')}amix=inputs=${film.placed.length}:normalize=0:duration=longest,highpass=f=70,volume=4dB,alimiter=limit=0.72:level=false,apad[a]`);
  const name = `${cut}${TAG}`, mp4 = path.join(FINAL, `${name}.mp4`);
  ffmpeg(...inputs, '-filter_complex', filters.join(';'), '-map', '[v]', '-map', '[a]', '-t', film.end.toFixed(3), '-c:v', 'libx264', '-preset', 'slow', '-crf', '18',
    '-profile:v', 'high', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-movflags', '+faststart', mp4);
  fs.writeFileSync(path.join(FINAL, `${name}.srt`), film.captions.map((c, i) => `${i + 1}\n${stamp(c.from, ',')} --> ${stamp(c.to, ',')}\n${c.text}\n`).join('\n'));
  fs.writeFileSync(path.join(FINAL, `${name}.vtt`), 'WEBVTT\n\n' + film.captions.map((c) => `${stamp(c.from, '.')} --> ${stamp(c.to, '.')}\n${c.text}\n`).join('\n'));
  ffmpeg('-ss', (film.placed[0].at + 2.2).toFixed(2), '-i', mp4, '-frames:v', '1', '-q:v', '3', path.join(FINAL, `${name}-poster.jpg`));
  // the media gate: the first frame, the end of every line, a moment after every action, and a contact sheet
  const dir = path.join(FINAL, `${name}-frames`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const shots = film.placed.map((p, i) => [p.id, (i + 1 < film.placed.length ? film.placed[i + 1].at - 0.55 : film.end - 1)]);
  shots.unshift(['first', 0.2]);
  for (const [k, v] of Object.entries(film.marks)) shots.push([k.replace('.', '-'), Math.min(film.end - 0.1, v + 0.7)]);
  for (const [name, at] of shots) ffmpeg('-ss', at.toFixed(2), '-i', mp4, '-frames:v', '1', '-q:v', '2', path.join(dir, `${at.toFixed(1).padStart(4, '0')}s-${name}.jpg`));
  const cols = css[0] > css[1] ? 4 : 8;
  ffmpeg('-i', mp4, '-vf', `fps=1/${(film.end / (cols * (css[0] > css[1] ? 5 : 2))).toFixed(3)},scale=${css[0] > css[1] ? 640 : 300}:-2,tile=${cols}x${css[0] > css[1] ? 5 : 2}:padding=6:color=white`, '-frames:v', '1', '-q:v', '3', path.join(FINAL, `${name}-sheet.jpg`));
  console.log(`${name}: ${(fs.statSync(mp4).size / 1e6).toFixed(1)} MB, ${film.end.toFixed(1)} s, ${W}x${H}`);
}

/** A silent GIF of parts of the demo: the picture without its caption band, over a band with its own words. */
function gif(name, film, parts, [w, h], fps = 15) {
  const { css, dpr } = CUTS['demo-16x9'];
  const picture = Math.round(w * (css[1] - CAP_H) / css[0]);
  const inputs = [], filters = [];
  parts.forEach(({ from, to, text }, i) => {
    inputs.push(...frameList(film, path.join(OUT, `${name}-${i}.txt`), from, to));
    const words = path.join(OUT, `${name}-${i}.caption.txt`);
    fs.writeFileSync(words, text);
    filters.push(`[${i}:v]fps=${fps},crop=${Math.round(css[0] * dpr)}:${Math.round((css[1] - CAP_H) * dpr)}:0:0,scale=${w}:${picture}:flags=lanczos,setsar=1,pad=${w}:${h}:0:0:color=0x060912,` +
      `drawtext=fontfile='/System/Library/Fonts/Supplemental/Arial Bold.ttf':textfile='${words}':fontsize=${Math.round((h - picture) * 0.3)}:fontcolor=white:x=(w-text_w)/2:y=${picture}+(${h - picture}-text_h)/2${i === parts.length - 1 ? ',tpad=stop_mode=clone:stop_duration=1.2' : ''}[p${i}]`);
  });
  filters.push(`${parts.map((_, i) => `[p${i}]`).join('')}concat=n=${parts.length}:v=1:a=0,split[x][y]`, '[x]palettegen=stats_mode=full[pal]', '[y][pal]paletteuse=dither=none:diff_mode=rectangle[g]');
  const file = path.join(FINAL, `${name}.gif`);
  ffmpeg(...inputs, '-filter_complex', filters.join(';'), '-map', '[g]', '-loop', '0', file);
  ffmpeg('-i', file, '-vf', 'fps=1,scale=640:-2,tile=4x4:padding=6:color=white', '-frames:v', '1', '-q:v', '3', path.join(FINAL, `${name}-sheet.jpg`));
  console.log(`${name}.gif: ${(fs.statSync(file).size / 1e6).toFixed(2)} MB, ${w}x${h}`);
}

const voice = JSON.parse(fs.readFileSync(path.join(OUT, 'voice.json'), 'utf8'));
fs.mkdirSync(FINAL, { recursive: true });
const reuse = arg('reuse').split(',');
/** The takes of one part, filmed now or kept from an earlier run. */
async function takesOf(cut, part, shoot) {
  const file = path.join(OUT, `takes-${cut}-${part}${TAG}.json`);
  if (!reuse.includes(part) || !fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(await shoot()));
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function extension() {
  const built = build().results.find((r) => r.target === 'chromium');
  if (built.problems.length) throw new Error(built.problems.join('; '));
  return built.dir;
}
const cuts = Object.keys(CUTS).filter((cut) => !arg('only') || arg('only') === cut);
const takes = {};
let failed = 0;
const step = async (name, fn) => { try { return await fn(); } catch (err) { failed++; console.error(`${name} FAILED: ${err.stack || err}`); return null; } };
for (const cut of cuts) {
  takes[cut] = { page: await step(`${cut} page`, () => takesOf(cut, 'page', () => filmPage(cut, voice[cut], extension()))) };
  if (voice[cut].editor) takes[cut].editor = await step(`${cut} editor`, () => takesOf(cut, 'editor', () => filmEditor(cut, voice[cut])));
}
for (const cut of cuts) {
  const { page, editor } = takes[cut];
  if (!page || editor === null) continue;
  // the editor goes before the end card, the page's last take
  const film = join(editor ? [...page.slice(0, -1), ...editor, page.at(-1)] : page);
  if (!process.argv.includes('--gifs')) await step(`${cut} render`, () => render(cut, film));
  if (!editor || TAG) continue;
  const m = film.marks;
  await step('browser.gif', () => gif('browser', film, [
    { from: m['page.flagged'] - 0.4, to: m['page.flagged'] + 1.7, text: 'Your .env holds real keys' },
    { from: m['page.paste'] - 1, to: m['page.masked'] + 2.6, text: 'Paste it: they turn into placeholders' },
    { from: m['page.send'] + 0.3, to: m['page.answered'] + 2.2, text: 'The answer shows real values on your screen only' }
  ], [1270, 760]));
  await step('editor.gif', () => gif('editor', film, [
    { from: m['editor-copy.start'] + 0.3, to: m['editor-copy.pasted'] + 2, text: 'Copy sanitized: the AI gets placeholders' },
    { from: m['editor-restore.start'] + 0.3, to: m['editor-restore.restore'] + 2.4, text: 'Restore: your real values are back' }
  ], [1280, 720]));
}
process.exitCode = failed ? 1 : 0;
