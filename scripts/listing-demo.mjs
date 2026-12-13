#!/usr/bin/env node
// Captures the listing demo image (assets/demo-sanitize-restore.png, #37) from the real web playground
// (963239327/craftleaf-studio extensions/pasteshield/): the built-in .env sample → Sanitize → a mock AI reply
// with placeholders → Restore. Fake demo secrets only. Muted headless Chromium, analytics blocked.
//
// Usage: node scripts/listing-demo.mjs [url or file] [out.png]
// Needs Playwright: PLAYWRIGHT=/path/to/node_modules/playwright, or playwright resolvable from here.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';

const DEFAULT_URL = 'https://963239327.github.io/craftleaf-studio/extensions/pasteshield/';
const arg = process.argv[2] || DEFAULT_URL;
const url = fs.existsSync(arg) ? pathToFileURL(arg).href : arg;
const out = process.argv[3] || new URL('../assets/demo-sanitize-restore.png', import.meta.url).pathname;
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  await page.route(/\/api\/send|google-analytics|googletagmanager|gameanalytics|umami|plausible/, (r) => r.abort());
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  // The sticky header would be drawn over a section taller than the viewport.
  await page.addStyleTag({ content: '.navbar { position: static !important; }' });
  await page.click('#runSanitizeBtn');
  await page.click('#generateAiMockBtn');
  await page.click('#runRestoreBtn');
  await page.waitForTimeout(800);
  const state = await page.evaluate(() => ({
    raw: document.querySelector('#rawInputArea').value,
    sanitized: document.querySelector('#sanitizedOutputArea').value,
    restored: document.querySelector('#restoreTestArea').value
  }));
  const placeholder = /<[A-Z][A-Z0-9_]+_\d+>/;
  if (!placeholder.test(state.sanitized)) throw new Error('sanitize produced no placeholder');
  if (placeholder.test(state.restored)) throw new Error('restore left a placeholder behind');
  const box = page.locator('#playground');
  await box.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await box.screenshot({ path: out });
  console.log(JSON.stringify({ out, bytes: fs.statSync(out).size, ...(await box.boundingBox()) }));
} finally {
  await browser.close();
}
