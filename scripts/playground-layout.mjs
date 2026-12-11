#!/usr/bin/env node
// Layout check for the PasteShield playground page (963239327/craftleaf-studio extensions/pasteshield/, #23).
// Muted headless Chromium at phone, landscape and desktop sizes, in English and Chinese: the page must not
// scroll sideways, and every header control must sit inside the viewport (and inside its scroll box), be at
// least 24×24 px, be the element hit at its centre and keep its label on one line. The 中文 / EN toggle is
// tapped and must switch the page to Chinese.
//
// Usage: node scripts/playground-layout.mjs [url or file]   (default: the live page)
// Needs Playwright: PLAYWRIGHT=/path/to/node_modules/playwright, or playwright resolvable from here.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';

const DEFAULT_URL = 'https://963239327.github.io/craftleaf-studio/extensions/pasteshield/';
const SIZES = [[360, 740], [375, 667], [390, 844], [844, 390], [768, 1024], [1280, 800]];

const arg = process.argv[2] || DEFAULT_URL;
const url = fs.existsSync(arg) ? pathToFileURL(arg).href : arg;
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');

function measure() {
  const out = { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, controls: [] };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  for (const el of document.querySelectorAll('.navbar a, .navbar button')) {
    const r = el.getBoundingClientRect();
    const label = el.innerText.trim().replace(/\s+/g, ' ');
    const problems = [];
    if (r.left < 0 || r.top < 0 || r.right > vw + 0.5 || r.bottom > vh + 0.5) problems.push('outside the viewport');
    for (let box = el.parentElement; box; box = box.parentElement) {
      const s = getComputedStyle(box);
      if (/(auto|scroll|hidden)/.test(s.overflowX + s.overflowY)) {
        const b = box.getBoundingClientRect();
        if (r.left < b.left - 0.5 || r.right > b.right + 0.5 || r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5) problems.push('clipped by its box');
        break;
      }
    }
    if (r.width < 24 || r.height < 24) problems.push(`${Math.round(r.width)}×${Math.round(r.height)} px is under 24×24`);
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit || !(hit === el || el.contains(hit))) problems.push('another element covers its centre');
    const lines = new Set();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(t);
      for (const x of range.getClientRects()) if (x.width > 0) lines.add(Math.round(x.bottom));
    }
    if (lines.size > 1) problems.push('label wraps onto ' + lines.size + ' lines');
    if (problems.length) out.controls.push(`"${label}": ${problems.join(', ')}`);
  }
  return out;
}

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const failures = [];
try {
  for (const [width, height] of SIZES) {
    const phone = width < 700;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone });
    await context.route(/umami|google-analytics|googletagmanager|gameanalytics|\/api\/send/, (route) => route.abort());
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'load' });
    for (const lang of ['en', 'zh']) {
      if (lang === 'zh') {
        await page.locator('#langToggleBtn').click({ timeout: 3000 }).catch((e) => failures.push(`${width}×${height}: cannot tap 中文 / EN (${e.message.split('\n')[0]})`));
        if (!(await page.evaluate(() => document.body.classList.contains('lang-zh')))) {
          failures.push(`${width}×${height}: 中文 / EN did not switch the page to Chinese`);
          continue;
        }
      }
      const m = await page.evaluate(measure);
      const where = `${width}×${height} ${lang}`;
      if (m.scrollWidth > m.innerWidth) failures.push(`${where}: page scrolls sideways (${m.scrollWidth} > ${m.innerWidth})`);
      for (const c of m.controls) failures.push(`${where}: ${c}`);
    }
    await context.close();
  }
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`❌ playground layout: ${failures.length} problem(s) on ${url}\n  ` + failures.join('\n  '));
  process.exit(1);
}
console.log(`✅ playground layout: header fits at ${SIZES.map((s) => s.join('×')).join(', ')} in English and Chinese (${url})`);
