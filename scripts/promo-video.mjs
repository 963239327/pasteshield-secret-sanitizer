#!/usr/bin/env node
/**
 * YouTube demo (16:9) and Short (9:16) of the real browser extension (#125).
 * Films dist/browser/chromium unpacked in muted headless Chromium on a local demo chat page served on a supported chat
 * URL (Playwright routes; every DNS lookup is blocked, so no request leaves the machine; every key is fake). The
 * "What the AI chat receives" panel and the terminal are canvas drawings of the page's real text and the real CLI
 * output, so the extension's local reveal cannot paint over them. Narration: edge-tts (synthetic voice, needs the
 * network, nothing is played aloud). Writes <out>/<cut>.mp4, <cut>.srt (the captions, also burned in) and
 * <cut>-frames/ with the first, middle, last and busiest frames for the media gate (D-030).
 *
 *   FFMPEG=<ffmpeg with libx264> ~/.cache/oog-wt/heavy.sh node scripts/promo-video.mjs [--only=<cut>] [--out=<dir>]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { build, ROOT } from './pack-browser.mjs';

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').slice(name.length + 3);
const OUT = path.resolve(arg('out') || path.join(os.tmpdir(), 'pasteshield-promo'));
const VOICE = 'en-US-AndrewNeural';
const RATE = '+5%';

// fake values, split so secret scanners do not flag this file
const KEY = 'sk-proj-' + 'q7Hd2Lx9Vb4Nc8Tw3Kz6Rm1Pf5Yg0Js' + 'Ae7Ui2Oy9Bt4Wn';
const GH = 'ghp_' + 'R7tK2mQ9xV4bN8cL1zH6' + 'wP3yJ5dF0sG2aE9u';
const DB = 'postgres://billing:' + 'Tr0ub4dor-77' + '@db.internal.example:5432/billing';
const TYPED = 'sk-proj-' + 'Lm4Rt8Zx2Qw6Ev1By5' + 'Nu9Ki3Oj7Ph0Gc4Fd8Sa2';
const ENV = `OPENAI_API_KEY=${KEY}\nGITHUB_TOKEN=${GH}\nDATABASE_URL=${DB}\nPORT=8080\n`;

const CUTS = {
  'demo-16x9': {
    css: [1280, 720], dpr: 1.5, tall: false,
    lines: {
      hook: 'Pasting code into ChatGPT or Claude? Your API keys go with it.',
      env: ['This .env file holds an OpenAI key, a GitHub token and a database password. Paste it into an AI chat, and all three leave your machine.',
        'This dot-env file holds an OpenAI key, a GitHub token and a database password. Paste it into an AI chat, and all three leave your machine.'],
      paste: 'With the free PasteShield extension, the paste is masked before the chat page can read it. The chat only gets placeholders.',
      reply: 'Send it as usual. When the answer quotes a placeholder, PasteShield shows the real value on your screen only, so the code you copy just works.',
      typed: 'A key you type by hand is masked too, the moment you press Enter.',
      sites: 'It works on ChatGPT, Claude, Gemini, Copilot, Perplexity, DeepSeek, Grok and Le Chat.',
      cli: 'The same engine runs in VS Code, Cursor and the terminal.',
      end: 'Everything runs on your device: no account, no cloud, no telemetry. Get PasteShield free for Chrome, Edge and VS Code. Links are in the description.'
    }
  },
  'short-9x16': {
    css: [540, 960], dpr: 2, tall: true,
    lines: {
      hook: 'Stop pasting your API keys into ChatGPT.',
      paste: 'This free extension masks secrets the moment you paste. The AI only sees placeholders.',
      reply: 'When it answers, your real values show up on your screen only.',
      end: 'PasteShield. Free for Chrome, Edge and VS Code.'
    }
  }
};

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 6).join(' ')} failed: ${(r.stderr || r.error || '').toString().slice(-1500)}`);
  return r.stdout;
};

/** Seconds of audio in a PCM WAV file (reads the fmt and data chunks). */
function wavSeconds(file) {
  const b = fs.readFileSync(file);
  let at = 12, rate = 0, block = 0;
  while (at < b.length - 8) {
    const id = b.toString('ascii', at, at + 4), size = b.readUInt32LE(at + 4);
    if (id === 'fmt ') { rate = b.readUInt32LE(at + 12); block = b.readUInt16LE(at + 20); }
    if (id === 'data') return size / (rate * block);
    at += 8 + size + (size % 2);
  }
  throw new Error(`no data chunk in ${file}`);
}

function narrate(cut, dir) {
  const voice = {};
  for (const [id, line] of Object.entries(CUTS[cut].lines)) {
    const [caption, spoken] = Array.isArray(line) ? line : [line, line];
    const mp3 = path.join(dir, `${id}.mp3`), wav = path.join(dir, `${id}.wav`);
    if (!fs.existsSync(wav)) {
      // the service now and then answers with no audio: five tries, two seconds apart
      for (let tries = 5; ; tries--) {
        try { run('python3', ['-m', 'edge_tts', '--voice', VOICE, `--rate=${RATE}`, '--text', spoken, '--write-media', mp3]); break; } catch (e) {
          if (tries === 1) throw e;
          spawnSync('sleep', ['2']);
        }
      }
      run(FFMPEG, ['-y', '-v', 'error', '-i', mp3, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', wav]);
    }
    voice[id] = { caption, wav, seconds: wavSeconds(wav) };
  }
  return voice;
}

/** Caption chunks of at most `max` characters, timed by their share of the line's characters. */
function chunks(text, seconds, max) {
  const words = text.split(' ');
  const out = [];
  let cur = '';
  for (const w of words) {
    if (cur && (cur + ' ' + w).length > max) { out.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) out.push(cur);
  const total = out.reduce((n, c) => n + c.length, 0);
  let before = 0;
  return out.map((c) => { const at = seconds * before / total; before += c.length; return { text: c, at, end: seconds * before / total }; });
}

const icon = 'data:image/png;base64,' + fs.readFileSync(path.join(ROOT, 'assets', 'icon-512.png')).toString('base64');

function pageHtml(tall) {
  return `<!doctype html><html lang="en" style="background:#0b1020"><head><meta charset="utf-8"><title>PasteShield demo</title><style>
:root{--bg:#0b1020;--panel:#11182b;--line:#24304d;--text:#e8edf7;--muted:#95a2bf;--green:#22c55e;--red:#f87171;--capH:${tall ? 150 : 92}px}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--bg);color:var(--text);font:16px/1.45 -apple-system,"SF Pro Text","Helvetica Neue",Arial,sans-serif;overflow:hidden}
.mono{font-family:"SF Mono",Menlo,Monaco,monospace}
.view{position:absolute;left:0;right:0;top:0;bottom:var(--capH);display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .45s ease;pointer-events:none}
.view.on{opacity:1;pointer-events:auto}
#cap{position:absolute;left:0;right:0;bottom:${tall ? 170 : 0}px;height:var(--capH);display:flex;align-items:center;justify-content:center;padding:0 ${tall ? 26 : 70}px;text-align:center;font-size:${tall ? 27 : 28}px;font-weight:650;line-height:1.3;color:#fff;background:${tall ? 'transparent' : '#060912'};text-shadow:0 2px 6px #000}
${tall ? '.view{bottom:320px} #safe{position:absolute;left:0;right:0;bottom:0;height:170px;background:var(--bg)}' : ''}
.hook{text-align:center;padding:0 40px}
.hook h1{font-size:${tall ? 44 : 60}px;line-height:1.12;margin:0 0 18px;font-weight:800;letter-spacing:-.02em}
.hook h1 .red{color:var(--red)}
.logo{display:inline-flex;align-items:center;gap:12px;font-size:${tall ? 24 : 26}px;font-weight:700;color:#cfe9db}
.logo img{width:${tall ? 48 : 52}px;height:${tall ? 48 : 52}px;border-radius:12px}
.editor{width:${tall ? 500 : 900}px;background:var(--panel);border:1px solid var(--line);border-radius:14px;overflow:hidden;box-shadow:0 20px 60px #0008}
.tabbar{display:flex;gap:8px;align-items:center;padding:10px 14px;border-bottom:1px solid var(--line);color:var(--muted);font-size:14px}
.dot{width:12px;height:12px;border-radius:50%;display:inline-block}
.code{padding:18px 22px;font-size:${tall ? 15 : 21}px;line-height:1.75;white-space:pre}
.k{color:#93c5fd}.v{color:#fde68a}
.secret{color:#fecaca;background:#7f1d1d55;border-radius:5px;padding:1px 4px;transition:background .3s,box-shadow .3s}
.secret.hot{background:#b91c1c99;box-shadow:0 0 0 2px #f87171}
.app{position:absolute;inset:0;display:flex}
.side{width:210px;background:#0d1424;border-right:1px solid var(--line);padding:16px 12px;display:${tall ? 'none' : 'block'}}
.side .brand{font-weight:700;margin:4px 8px 16px}
.side .item{padding:8px 10px;border-radius:8px;color:var(--muted);font-size:14px}
.side .item.on{background:#1b2540;color:var(--text)}
.side .tag{position:absolute;bottom:${tall ? 0 : 16}px;left:22px;font-size:12px;color:#7d8aa8}
.main{flex:1;display:flex;flex-direction:column;min-width:0;position:relative}
.top{height:48px;display:flex;align-items:center;padding:0 18px;border-bottom:1px solid var(--line);font-weight:600;gap:10px}
.top small{color:#7d8aa8;font-weight:500}
.thread{flex:1;overflow:hidden;padding:18px ${tall ? 14 : 28}px;display:flex;flex-direction:column;gap:14px;justify-content:flex-end}
.bubble{max-width:88%;padding:10px 14px;border-radius:14px;font-size:${tall ? 15 : 16}px;white-space:pre-wrap;word-break:break-word}
.me{align-self:flex-end;background:#1d2a4a}
.ai{align-self:flex-start;background:transparent;border:1px solid var(--line)}
.ai pre{margin:8px 0 0;padding:10px 12px;background:#070b16;border-radius:8px;font:${tall ? 13 : 15}px/1.6 "SF Mono",Menlo,monospace;white-space:pre-wrap;word-break:break-all}
.composer-wrap{margin:0 ${tall ? 12 : 28}px 18px;display:flex;align-items:flex-end;gap:10px;background:#141d33;border:1px solid #2c3a5e;border-radius:16px;padding:10px 10px 10px 16px}
.composer{flex:1;min-height:28px;max-height:${tall ? 230 : 190}px;overflow:hidden;outline:none;font-size:${tall ? 15 : 16}px;white-space:pre-wrap;word-break:break-all}
.composer:empty::before{content:'Message the AI…';color:#7d8aa8}
.composer p{margin:0;font-family:"SF Mono",Menlo,monospace;font-size:${tall ? 14 : 15}px}
#send{width:38px;height:38px;border-radius:50%;border:0;background:#e8edf7;color:#0b1020;font-size:18px;font-weight:800}
.inspect{width:330px;border-left:1px solid var(--line);background:#0d1424;padding:16px;display:${tall ? 'none' : 'flex'};flex-direction:column;gap:10px}
.inspect h4{margin:0;font-size:14px;color:#cfe9db;display:flex;gap:8px;align-items:center}
.inspect canvas{width:298px;height:300px;background:#070b16;border-radius:10px;border:1px solid var(--line)}
.inspect p{margin:0;color:#7d8aa8;font-size:13px}
#key{position:absolute;padding:8px 14px;border-radius:10px;background:#f8fafc;color:#0b1020;font:700 22px/1 -apple-system,Arial;box-shadow:0 6px 0 #94a3b8,0 10px 30px #0009;opacity:0;transition:opacity .2s;z-index:5}
#ptr{position:absolute;left:0;top:0;width:30px;height:30px;transition:transform .7s cubic-bezier(.3,.7,.3,1);z-index:6;pointer-events:none;filter:drop-shadow(0 3px 4px #000a)}
.term{width:${tall ? 500 : 900}px}
.term canvas{display:block;width:100%;height:${tall ? 300 : 330}px}
.chips{display:flex;gap:12px;justify-content:center;margin-top:22px;flex-wrap:wrap}
.chip{padding:8px 16px;border-radius:999px;border:1px solid #2c3a5e;background:#121a2e;font-weight:650;font-size:${tall ? 17 : 19}px}
.chip.g{border-color:#166534;background:#052e1a;color:#bbf7d0}
.end{text-align:center}
.end img{width:${tall ? 120 : 132}px;height:${tall ? 120 : 132}px;border-radius:28px;box-shadow:0 18px 60px #22c55e33}
.end h2{font-size:${tall ? 46 : 56}px;margin:18px 0 6px;letter-spacing:-.02em}
.end .sub{font-size:${tall ? 21 : 24}px;color:#cbd5e1}
.end .go{margin-top:24px;font-size:${tall ? 22 : 24}px;color:#86efac;font-weight:700}
</style></head><body class="${tall ? 'tall' : 'wide'}">
<section id="v-hook" class="view"><div class="hook"><h1>Pasting code into ChatGPT?<br><span class="red">Your API keys go with it.</span></h1><div class="logo"><img src="${icon}" alt="">PasteShield</div></div></section>
<section id="v-env" class="view"><div class="editor"><div class="tabbar"><span class="dot" style="background:#ef4444"></span><span class="dot" style="background:#f59e0b"></span><span class="dot" style="background:#22c55e"></span>&nbsp; billing-service / .env</div>
<div class="code mono" id="envcode"></div></div></section>
<section id="v-chat" class="view"><div class="app">
  <aside class="side"><div class="brand">AI chat</div><div class="item on">New chat</div><div class="item">Billing webhook retries</div><div class="item">Refactor the cron job</div><div class="tag">Demo page · all keys are fake</div></aside>
  <main class="main"><div class="top">New chat <small>· demo page, fake keys</small></div><div id="replies" class="thread"></div>
    <div class="composer-wrap"><div id="prompt-textarea" class="ProseMirror composer" contenteditable="true" aria-label="Message" data-editor></div><button id="send" aria-label="Send">↑</button></div></main>
  <aside class="inspect"><h4>🔍 What the AI chat receives</h4><canvas id="wire" width="${298 * 1.5}" height="${300 * 1.5}"></canvas><p>The page's own text, drawn here as it is.</p></aside>
</div></section>
<section id="v-sites" class="view"><div class="end"><div class="sub">Masks pastes, drops and typed keys on</div>
<div class="chips" style="max-width:${tall ? 480 : 900}px;margin:22px auto 0">${['ChatGPT', 'Claude', 'Gemini', 'Microsoft Copilot', 'Perplexity', 'DeepSeek', 'Grok', 'Le Chat'].map((n) => `<span class="chip">${n}</span>`).join('')}</div></div></section>
<section id="v-cli" class="view"><div><div class="editor term"><div class="tabbar"><span class="dot" style="background:#ef4444"></span><span class="dot" style="background:#f59e0b"></span><span class="dot" style="background:#22c55e"></span>&nbsp; Terminal</div><canvas id="termc"></canvas></div>
<div class="chips"><span class="chip">VS Code</span><span class="chip">Cursor</span><span class="chip">Terminal</span><span class="chip">MCP</span></div></div></section>
<section id="v-end" class="view"><div class="end"><img src="${icon}" alt=""><h2>PasteShield</h2><div class="sub">Masks secrets before AI sees them</div>
<div class="chips"><span class="chip">Chrome</span><span class="chip">Edge</span><span class="chip">VS Code</span><span class="chip g">Free · local · no telemetry</span></div>
<div class="go">${tall ? 'Search “PasteShield”' : 'Links in the description'}</div></div></section>
<div id="cap"></div>${tall ? '<div id="safe"></div>' : ''}
<div id="key">⌘ V</div>
<svg id="ptr" viewBox="0 0 24 24"><path d="M3 2l7.5 19 2.6-7.9L21 10.6z" fill="#fff" stroke="#0b1020" stroke-width="1.4" stroke-linejoin="round"/></svg>
<script>
  window.show = (id) => document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === 'v-' + id));
  window.cap = (t) => { document.getElementById('cap').textContent = t; };
  const ptr = document.getElementById('ptr');
  ptr.style.transform = 'translate(' + (innerWidth * 0.7) + 'px,' + (innerHeight * 0.55) + 'px)';
  ptr.style.opacity = 0;
  window.pointAt = (sel, dx = 0.5, dy = 0.5) => {
    const el = typeof sel === 'string' ? document.querySelector(sel) : sel; const r = el.getBoundingClientRect();
    ptr.style.transform = 'translate(' + (r.left + r.width * dx) + 'px,' + (r.top + r.height * dy) + 'px)';
  };
  window.hidePointer = () => { ptr.style.opacity = 0; };
  window.showPointer = () => { ptr.style.opacity = 1; };
  window.keycap = (sel) => {
    const k = document.getElementById('key'); const r = document.querySelector(sel).getBoundingClientRect();
    k.style.left = (r.left + 20) + 'px'; k.style.top = (r.top - 64) + 'px'; k.style.opacity = 1;
    setTimeout(() => { k.style.opacity = 0; }, 1100);
  };
  // the .env as an editor shows it: raw values, flagged
  window.renderEnv = (env) => {
    const code = document.getElementById('envcode'); code.innerHTML = '';
    for (const line of env.trim().split('\\n')) {
      const i = line.indexOf('='); const div = document.createElement('div');
      const k = document.createElement('span'); k.className = 'k'; k.textContent = line.slice(0, i);
      const v = document.createElement('span'); v.className = /^(PORT|DEBUG)$/.test(line.slice(0, i)) ? 'v' : 'secret'; v.textContent = line.slice(i + 1);
      div.append(k, '=', v); code.appendChild(div);
    }
  };
  window.heat = (n) => document.querySelectorAll('.secret').forEach((s, i) => s.classList.toggle('hot', i === n));
  // canvas text: what a node holds, drawn so no overlay can sit on it
  function drawText(canvas, lines, opts) {
    const ctx = canvas.getContext('2d'); const s = canvas.width / canvas.clientWidth;
    ctx.setTransform(s, 0, 0, s, 0, 0); ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    ctx.font = opts.font; let y = opts.top;
    for (const line of lines) {
      let x = opts.left;
      for (const part of line.split(/(<[A-Z][A-Z0-9_]*_\\d+>)/)) {
        if (!part) continue;
        const ph = /^<[A-Z][A-Z0-9_]*_\\d+>$/.test(part); const w = ctx.measureText(part).width;
        if (x + w > canvas.clientWidth - 8 && !ph && part.length > 4) {
          let cut = part.length; while (cut > 1 && x + ctx.measureText(part.slice(0, cut)).width > canvas.clientWidth - 8) cut--;
          ctx.fillStyle = opts.color; ctx.fillText(part.slice(0, cut), x, y); y += opts.lh; x = opts.left;
          ctx.fillText(part.slice(cut), x, y); x += ctx.measureText(part.slice(cut)).width; continue;
        }
        if (ph) { ctx.fillStyle = '#0f3d24'; ctx.fillRect(x - 2, y - opts.lh * 0.72, w + 4, opts.lh * 0.92); }
        ctx.fillStyle = ph ? '#86efac' : (opts.colorOf ? opts.colorOf(line) : opts.color); ctx.fillText(part, x, y); x += w;
      }
      y += opts.lh;
    }
  }
  window.drawWire = (text) => {
    const lines = []; for (const l of text.split('\\n')) lines.push(l);
    drawText(document.getElementById('wire'), lines, { font: '12.5px "SF Mono", Menlo, monospace', left: 12, top: 26, lh: 20, color: '#cbd5e1' });
  };
  window.drawTerm = (lines) => drawText(document.getElementById('termc'), lines,
    { font: (document.body.classList.contains('tall') ? 13 : 19) + 'px "SF Mono", Menlo, monospace', left: 20, top: 36,
      lh: document.body.classList.contains('tall') ? 24 : 32, color: '#e2e8f0', colorOf: (l) => l.startsWith('$') ? '#93c5fd' : '#e2e8f0' });
  const canvasFit = (c) => { const s = devicePixelRatio; c.width = c.clientWidth * s; c.height = c.clientHeight * s; };
  // the chat: a ProseMirror-like editor that handles its own paste and sends on Enter or the Send button
  const editor = document.querySelector('[data-editor]');
  editor.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    for (const line of text.split('\\n')) { if (!line) continue; const p = document.createElement('p'); p.textContent = line; editor.appendChild(p); }
  });
  const replies = document.getElementById('replies');
  const holds = () => [...editor.childNodes].map((n) => n.textContent).join('\\n');
  new MutationObserver(() => window.drawWire(holds())).observe(editor, { childList: true, subtree: true, characterData: true });
  window.sent = [];
  const send = () => {
    const text = holds(); if (!text.trim()) return;
    window.sent.push(text); window.drawWire(text);
    const b = document.createElement('div'); b.className = 'bubble me'; b.textContent = text; replies.appendChild(b);
    editor.textContent = '';
  };
  editor.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  document.getElementById('send').addEventListener('click', send);
  window.reply = (intro, code) => {
    const b = document.createElement('div'); b.className = 'bubble ai'; const p = document.createElement('div'); const pre = document.createElement('pre');
    b.append(p, pre); replies.appendChild(b);
    const all = intro + '\\u0000' + code; let i = 0;
    const step = () => { i = Math.min(all.length, i + 4); const [a, c = ''] = all.slice(0, i).split('\\u0000'); p.textContent = a; pre.textContent = c; if (i < all.length) setTimeout(step, 28); };
    step();
  };
  window.clearChat = () => { replies.textContent = ''; editor.textContent = ''; window.drawWire(''); };
  addEventListener('load', () => { document.querySelectorAll('canvas').forEach(canvasFit); window.drawWire(''); });
</script></body></html>`;
}

/** Width and height of a baseline or progressive JPEG. */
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

async function film(cut, voice, dir, extDir) {
  const { css, dpr, tall } = CUTS[cut];
  const outW = Math.round(css[0] * dpr), outH = Math.round(css[1] * dpr);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pasteshield-promo-profile-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    viewport: { width: css[0], height: css[1] },
    deviceScaleFactor: dpr,
    args: ['--headless=new', '--mute-audio', '--hide-scrollbars', '--host-resolver-rules=MAP * ~NOTFOUND',
      `--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
    permissions: ['clipboard-read', 'clipboard-write']
  });
  const errors = [];
  try {
    await context.route(/^https:\/\/chatgpt\.com\//, (route) => route.fulfill({ contentType: 'text/html', body: pageHtml(tall) }));
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('https://chatgpt.com/');
    await page.waitForTimeout(1500);
    // the settings page opens on install: close it so the film's tab has the focus
    for (const p of context.pages()) if (p !== page) await p.close();
    await page.bringToFront();
    await page.evaluate((env) => { window.renderEnv(env); window.show('hook'); }, ENV);
    await page.waitForTimeout(600);

    const frames = [];
    const cdp = await context.newCDPSession(page);
    cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      const file = path.join(dir, `f${String(frames.length).padStart(5, '0')}.jpg`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      frames.push({ file, t: metadata.timestamp });
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await page.evaluate(() => window.cap(''));
    const t0 = Date.now() / 1000;
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: outW, maxHeight: outH, everyNthFrame: 1 });
    const now = () => Date.now() / 1000 - t0;
    const placed = [];
    const captions = [];
    const wait = (ms) => page.waitForTimeout(ms);
    /** Starts a narration line and its captions; resolves when the line has been spoken. */
    const say = async (id) => {
      const v = voice[id]; const at = now(); placed.push({ wav: v.wav, at });
      const parts = chunks(v.caption, v.seconds, tall ? 44 : 78);
      for (const c of parts) captions.push({ text: c.text, from: at + c.at, to: at + c.end });
      await page.evaluate((list) => {
        for (const c of list) setTimeout(() => window.cap(c.text), c.at * 1000);
      }, parts);
      return { done: () => page.waitForTimeout(Math.max(0, (at + v.seconds - now()) * 1000)) };
    };
    const editor = '[data-editor]';

    // hook
    await wait(500);
    let line = await say('hook'); await line.done(); await wait(350);

    if (voice.env) {
      await page.evaluate(() => window.show('env')); await wait(450);
      line = await say('env');
      for (let i = 0; i < 3; i++) { await page.evaluate((n) => window.heat(n), i); await wait(voice.env.seconds * 1000 * 0.22); }
      await page.evaluate(() => window.heat(-1));
      await line.done(); await wait(300);
    }

    // paste
    await page.evaluate(() => { window.show('chat'); window.showPointer(); }); await wait(500);
    line = await say('paste');
    await page.evaluate(() => window.pointAt('[data-editor]', 0.2, 0.5)); await wait(500);
    await page.locator(editor).click();
    await page.keyboard.type('Why does the billing service get a 401? My config:', { delay: tall ? 18 : 24 });
    await page.evaluate((t) => navigator.clipboard.writeText(t), ENV);
    await page.evaluate((s) => window.keycap(s), editor); await wait(250);
    await page.keyboard.press('ControlOrMeta+V');
    await page.waitForFunction(() => document.querySelector('[data-editor]').textContent.includes('<OPENAI_KEY_1>'), null, { timeout: 5000 });
    const held = await page.evaluate(() => document.querySelector('[data-editor]').textContent);
    if (held.includes(KEY) || held.includes(GH) || held.includes('Tr0ub4dor')) throw new Error('a fake key reached the chat input');
    const status = page.locator('pasteshield-notice');
    await wait(700);
    if (!tall) { await page.evaluate(() => window.pointAt('#wire', 0.35, 0.18)); }
    else { await page.evaluate(() => window.pointAt('[data-editor]', 0.6, 0.55)); }
    const still = path.join(dir, '..', `${cut}-still.png`);
    await page.screenshot({ path: still });
    const stillAt = now();
    await line.done(); await wait(1000);

    // reply
    line = await say('reply');
    await page.evaluate(() => window.pointAt('#send')); await wait(650);
    await page.locator('#send').click(); await wait(700);
    const tokens = [...new Set((held.match(/<[A-Z][A-Z0-9_]*_\d+>/g) || []))];
    const keyTok = tokens.find((t) => t.startsWith('<OPENAI')) || tokens[0];
    const dbTok = tokens.find((t) => t.startsWith('<DB')) || tokens[tokens.length - 1];
    await page.evaluate(([k, d]) => window.reply('The 401 means the client never got your key. Pass it in explicitly:',
      `client = OpenAI(api_key="${k}")\ndb = connect("${d}")`), [keyTok, dbTok]);
    await wait(2600);
    await page.evaluate(() => window.pointAt('.ai pre', 0.42, 0.3));
    await line.done(); await wait(1000);

    if (voice.typed) {
      line = await say('typed');
      await page.locator(editor).click();
      await page.keyboard.type('Is this staging key still valid? ', { delay: 18 });
      await page.keyboard.type(TYPED, { delay: 12 });
      await wait(300); await page.keyboard.press('Enter'); await wait(900);
      const sent = await page.evaluate(() => window.sent[window.sent.length - 1] || '');
      if (sent.includes(TYPED)) throw new Error('the typed fake key was sent unmasked');
      await page.evaluate(() => window.pointAt('#wire', 0.5, 0.5));
      await line.done(); await wait(300);
    }

    if (voice.sites) {
      await page.evaluate(() => { window.hidePointer(); window.show('sites'); }); await wait(450);
      line = await say('sites'); await line.done(); await wait(400);
    }

    if (voice.cli) {
      const cliOut = run(process.execPath, [path.join(ROOT, 'bin', 'pasteshield-cli.js'), 'sanitize', '--quiet'], { input: ENV, env: { ...process.env, NODE_OPTIONS: '' } });
      await page.evaluate(() => { window.hidePointer(); window.show('cli'); }); await wait(450);
      line = await say('cli');
      const lines = ['$ npx pasteshield sanitize .env', ...cliOut.trim().split('\n')];
      for (let i = 1; i <= lines.length; i++) { await page.evaluate((l) => window.drawTerm(l), lines.slice(0, i)); await wait(i === 1 ? 650 : 180); }
      await line.done(); await wait(300);
    }

    await page.evaluate(() => { window.hidePointer(); window.show('end'); }); await wait(450);
    line = await say('end'); await line.done(); await wait(2000);
    await page.evaluate(() => window.cap('')); await wait(300);
    const end = now();
    await cdp.send('Page.stopScreencast');
    await wait(200);
    if (errors.length) throw new Error('page errors: ' + errors.join('; '));
    if (!frames.length) throw new Error('no frames');
    const [fw, fh] = jpegSize(frames[0].file);
    console.log(`${cut}: ${frames.length} frames at ${fw}x${fh}, ${end.toFixed(1)} s; notice count ${await status.count()}`);
    if (fw !== outW || fh !== outH) throw new Error(`frames are ${fw}x${fh}, not ${outW}x${outH}: would be upscaled`);
    return { frames: frames.map((f) => ({ ...f, t: f.t - t0 })), end, placed, captions, outW, outH, stillAt };
  } finally {
    await context.close();
  }
}

const srtTime = (s) => {
  const ms = Math.max(0, Math.round(s * 1000));
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

function render(cut, shot, dir) {
  const { frames, end, placed, captions, outW, outH } = shot;
  const list = ['ffconcat version 1.0'];
  for (let i = 0; i < frames.length; i++) {
    const from = i === 0 ? 0 : frames[i].t;
    const to = i + 1 < frames.length ? frames[i + 1].t : end;
    list.push(`file '${frames[i].file}'`, `duration ${Math.max(0.001, to - from).toFixed(4)}`);
  }
  list.push(`file '${frames[frames.length - 1].file}'`);
  const listFile = path.join(dir, 'frames.txt');
  fs.writeFileSync(listFile, list.join('\n') + '\n');
  const inputs = ['-f', 'concat', '-safe', '0', '-i', listFile];
  const filters = [`[0:v]fps=30,scale=${outW}:${outH}:flags=lanczos,format=yuv420p[v]`];
  placed.forEach((p, i) => {
    inputs.push('-i', p.wav);
    const ms = Math.round(p.at * 1000);
    filters.push(`[${i + 1}:a]adelay=delays=${ms}:all=1[a${i}]`);
  });
  filters.push(`${placed.map((_, i) => `[a${i}]`).join('')}amix=inputs=${placed.length}:normalize=0:duration=longest,apad[a]`);
  const mp4 = path.join(OUT, `${cut}.mp4`);
  run(FFMPEG, ['-y', '-v', 'error', ...inputs, '-filter_complex', filters.join(';'), '-map', '[v]', '-map', '[a]', '-t', end.toFixed(3),
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-profile:v', 'high', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', mp4]);
  fs.writeFileSync(path.join(OUT, `${cut}.srt`), captions.map((c, i) => `${i + 1}\n${srtTime(c.from)} --> ${srtTime(c.to)}\n${c.text}\n`).join('\n'));
  // media gate frames: first, middle, last and the busiest second (most screencast frames)
  let busiest = 0, best = 0;
  for (let i = 0; i < frames.length; i++) {
    let n = 0; for (let j = i; j < frames.length && frames[j].t < frames[i].t + 1; j++) n++;
    if (n > best) { best = n; busiest = frames[i].t + 0.5; }
  }
  const picks = { first: 0.6, middle: end / 2, last: end - 1.0, busiest, still: shot.stillAt + 0.05 };
  const fdir = path.join(OUT, `${cut}-frames`);
  fs.mkdirSync(fdir, { recursive: true });
  for (const [name, at] of Object.entries(picks)) {
    run(FFMPEG, ['-y', '-v', 'error', '-ss', at.toFixed(2), '-i', mp4, '-frames:v', '1', path.join(fdir, `${name}-${at.toFixed(1)}s.png`)]);
  }
  console.log(`${cut}: ${mp4} (${(fs.statSync(mp4).size / 1e6).toFixed(1)} MB, ${end.toFixed(1)} s), frames at ${JSON.stringify(Object.fromEntries(Object.entries(picks).map(([k, v]) => [k, +v.toFixed(1)])))}`);
}

const { results } = build();
const chromiumBuild = results.find((r) => r.target === 'chromium');
if (chromiumBuild.problems.length) throw new Error(chromiumBuild.problems.join('; '));
fs.mkdirSync(OUT, { recursive: true });
for (const cut of Object.keys(CUTS)) {
  if (arg('only') && arg('only') !== cut) continue;
  const dir = path.join(OUT, `${cut}-work`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'voice'), { recursive: true });
  const voiceDir = path.join(OUT, `voice-${cut}`);
  fs.mkdirSync(voiceDir, { recursive: true });
  const voice = narrate(cut, voiceDir);
  console.log(`${cut} voice: ${Object.entries(voice).map(([k, v]) => `${k} ${v.seconds.toFixed(1)}s`).join(', ')}`);
  if (process.argv.includes('--voice-only')) continue;
  const shot = await film(cut, voice, dir, chromiumBuild.dir);
  render(cut, shot, dir);
}
