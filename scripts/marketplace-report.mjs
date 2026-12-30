#!/usr/bin/env node
// Prints PasteShield's daily VS Code Marketplace page views, installs and uninstalls (#162).
// Usage: node scripts/marketplace-report.mjs [from: YYYY-MM-DD, default 2026-12-15]
// — means the store sent no count for that day; it seems to leave out zeros.
// Reads the publisher hub's own data (GET only) through the saved `marketplace` session.
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HUB = 'https://marketplace.visualstudio.com/manage/publishers/craftleaf-studio/extensions/pasteshield-ai-secret-sanitizer/hub';
const STATS = '/_apis/gallery/publishers/craftleaf-studio/extensions/pasteshield-ai-secret-sanitizer/stats';
const SERIES = ['webPageViews', 'installCount', 'uninstallCount'];
const DAY = 86400000;
// The store sends only counts above 0, so a short window can lack a series; read back to the first release.
const HISTORY = '2026-11-15';

export function dailyTable(stats, from, to) {
  if (!Array.isArray(stats?.dailyStats)) throw new Error('No dailyStats in the Marketplace response; its format changed.');
  const days = new Map();
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY) {
    days.set(new Date(t).toISOString().slice(0, 10), {});
  }
  if (!days.size) throw new Error(`No days between ${from} and ${to}.`);
  const seen = new Set();
  for (const { statisticDate, counts } of stats.dailyStats) {
    const row = days.get(String(statisticDate).slice(0, 10));
    for (const name of SERIES) {
      if (typeof counts?.[name] !== 'number') continue;
      seen.add(name);
      if (row) row[name] = (row[name] || 0) + counts[name];
    }
  }
  const missing = SERIES.filter((name) => !seen.has(name));
  if (missing.length) throw new Error(`Missing from every day of the Marketplace response: ${missing.join(', ')}.`);
  const total = SERIES.map((name) => [...days.values()].reduce((sum, row) => sum + (row[name] || 0), 0));
  return ['| Day (UTC) | Page views | Installs | Uninstalls |', '| --- | --: | --: | --: |',
    ...[...days].map(([day, row]) => `| ${day} | ${SERIES.map((name) => row[name] ?? '—').join(' | ')} |`),
    `| **Total** | ${total.join(' | ')} |`].join('\n');
}

export async function readStats(page, days) {
  await page.goto(HUB, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(5000);
  if (!page.url().startsWith(HUB)) throw new Error(`Signed out: the publisher hub sent us to ${new URL(page.url()).host}.`);
  const denied = /\b40[13] - .*/.exec(await page.evaluate(() => document.body.innerText));
  if (denied) throw new Error(`This browser's account cannot open the craftleaf-studio publisher hub (${denied[0].slice(0, 60)}).`);
  const { status, type, body } = await page.evaluate(async (url) => {
    const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
    return { status: res.status, type: res.headers.get('content-type') || '', body: await res.text() };
  }, `${STATS}?days=${days}`);
  if (status !== 200 || !type.includes('json')) throw new Error(`Marketplace stats answered ${status} (${type || 'no content type'}).`);
  return JSON.parse(body);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const from = process.argv[2] || '2026-12-15';
  const to = new Date().toISOString().slice(0, 10);
  // the saved publisher session (accounts.md); its helper keeps the session file as it is
  const { openAuthed } = await import(pathToFileURL(path.join(os.homedir(), 'MyGames', 'oops-only-guy', 'scripts', 'listings.mjs')).href);
  const { ctx, close } = await openAuthed('marketplace');
  const page = await ctx.newPage();
  try {
    const stats = await readStats(page, Math.round((Date.parse(to) - Date.parse(HISTORY)) / DAY) + 1);
    console.log(`Read ${new Date().toISOString()} from the publisher hub\n\n${dailyTable(stats, from, to)}`);
  } finally { await close(); }
}
