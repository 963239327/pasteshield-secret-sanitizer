#!/usr/bin/env node
// Captures the Marketplace listing images of the real extension in a real VS Code workbench (#147):
//   assets/editor-copy-sanitized.png (hero): the built-in fake .env sample (PasteShield: Open Sample) and,
//     beside it, what Copy Sanitized Selection (Cmd+Alt+C) put on the clipboard, pasted into an untitled editor.
//   assets/editor-restore-reply.png: an AI-style reply holding those placeholders and, beside it, the same reply
//     after Restore (Cmd+Alt+R) put the fake values back.
//   assets/editor-hide-on-screen.png: a .env and an appsettings.json from disk, their fake values drawn as dots (#161).
// The workbench is code-server (free release tarball, local port, no account, telemetry off) with the released
// .vsix installed, in muted headless Chromium at 1280x800. HOME and user data live in a scratch folder, so no
// personal path or agent install shows up. Fails when a placeholder or the status-bar item is missing, or when a
// fake secret value appears in the masked pane of the hero or is painted in the last image.
//
// Usage: node scripts/listing-editor-demo.mjs --code-server <dir with bin/code-server> --vsix <released .vsix> [--out <dir>]
// Needs Playwright: PLAYWRIGHT=/path/to/node_modules/playwright, or playwright resolvable from here.
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
function opt(name, fallback) {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : fallback;
}
const codeServerDir = opt('code-server');
const vsix = opt('vsix');
const outDir = opt('out', new URL('../assets/', import.meta.url).pathname);
if (!codeServerDir || !vsix) {
  console.error('Usage: node scripts/listing-editor-demo.mjs --code-server <dir> --vsix <file.vsix> [--out <dir>]');
  process.exit(2);
}
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');

const SAMPLE_SECRETS = [
  'sk-' + 'proj-' + 'Fake1234567890abcdefFAKE1234567890abcdef',
  'AKIA' + 'FAKE1234567890AB',
  'ghp_' + 'Fake' + '0123456789abcdefghijklmnopqrstuv',
  'FakePassw0rd'
];
const PLACEHOLDER = /<[A-Z][A-Z0-9_]*_\d+>/g;
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pasteshield-editor-demo-'));
const home = path.join(scratch, 'home');
const userData = path.join(scratch, 'user-data');
const extDir = path.join(scratch, 'extensions');
fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
fs.mkdirSync(home, { recursive: true });
fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify({
  'workbench.colorTheme': 'Default Dark Modern',
  'workbench.startupEditor': 'none',
  'workbench.welcomePage.walkthroughs.openOnInstall': false,
  'workbench.tips.enabled': false,
  'workbench.editor.languageDetection': false,
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'extensions.autoCheckUpdates': false,
  'extensions.ignoreRecommendations': true,
  'security.workspace.trust.enabled': false,
  'editor.minimap.enabled': false,
  'editor.lightbulb.enabled': 'off',
  'typescript.disableAutomaticTypeAcquisition': true,
  'editor.fontSize': 15,
  'editor.wordWrap': 'on',
  'chat.disableAIFeatures': true,
  'window.commandCenter': false
}, null, 2));

const bin = path.join(codeServerDir, 'bin', 'code-server');
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share') };
const common = ['--user-data-dir', userData, '--extensions-dir', extDir, '--disable-telemetry', '--disable-update-check'];
execFileSync(bin, [...common, '--install-extension', path.resolve(vsix)], { env, stdio: 'pipe' });

const port = 20000 + Math.floor(Math.random() * 20000);
const server = spawn(bin, [...common, '--auth', 'none', '--bind-addr', '127.0.0.1:' + port,
  '--disable-workspace-trust', '--disable-getting-started-override', '--disable-proxy', '--ignore-last-opened'], { env, stdio: 'pipe' });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
const base = 'http://127.0.0.1:' + port;
for (let i = 0; ; i++) {
  try { if ((await fetch(base + '/healthz')).ok) break; } catch { /* not up yet */ }
  if (i > 120) throw new Error('code-server did not start:\n' + serverLog.slice(-2000));
  await new Promise((r) => setTimeout(r, 500));
}

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, colorScheme: 'dark' });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  await context.addInitScript(() => {
    if (window.speechSynthesis) window.speechSynthesis.speak = () => {};
  });
  await context.route(/\/api\/send|google-analytics|googletagmanager|gameanalytics|umami|plausible|dc\.services\.visualstudio\.com|mobile\.events\.data\.microsoft\.com/, (r) => r.abort());
  let page = await context.newPage();
  await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator('.monaco-workbench').waitFor({ timeout: 60000 });
  const status = page.locator('.statusbar-item', { hasText: 'PasteShield' }).first();
  await status.waitFor({ timeout: 60000 });

  async function run(title, opensPicker = false) {
    await page.keyboard.press('F1');
    const input = page.locator('.quick-input-widget input');
    await input.waitFor();
    await input.fill('>' + title);
    const row = page.locator('.quick-input-list .monaco-list-row', { hasText: title }).first();
    try {
      await row.waitFor({ timeout: 10000 });
    } catch (err) {
      const seen = await page.locator('.quick-input-list .monaco-list-row').allInnerTexts();
      throw new Error('command not in the palette: ' + title + ' (saw: ' + seen.slice(0, 5).join(' | ') + ')');
    }
    await row.click();
    if (opensPicker) return;
    await page.locator('.quick-input-widget').waitFor({ state: 'hidden' });
    await page.waitForTimeout(400);
  }
  async function clearNotifications() {
    await run('Notifications: Clear All Notifications');
  }
  async function paneText(group) {
    return page.locator('.editor-group-container').nth(group).locator('.view-lines').innerText();
  }
  async function setLanguage(name) {
    await run('Change Language Mode', true);
    const input = page.locator('.quick-input-widget input');
    await page.waitForTimeout(300);
    await input.fill(name);
    await page.locator('.quick-input-list .monaco-list-row', { hasText: name }).first().waitFor();
    await page.keyboard.press('Enter');
    await page.locator('.quick-input-widget').waitFor({ state: 'hidden' });
    await page.waitForTimeout(300);
  }
  async function pasteText(text) {
    await page.evaluate((t) => navigator.clipboard.writeText(t), text);
    await page.keyboard.press(MOD + '+V');
    await page.waitForTimeout(500);
  }
  async function settle() {
    await page.mouse.move(1270, 400);
    await page.waitForTimeout(1200);
  }

  async function showEditorsOnly() {
    for (const [part, toggle] of [['sidebar', 'Primary Side Bar'], ['auxiliarybar', 'Secondary Side Bar'], ['panel', 'Panel']]) {
      if (await page.locator('.part.' + part).first().isVisible()) await run('View: Toggle ' + toggle + ' Visibility');
    }
    await clearNotifications();
  }
  await showEditorsOnly();

  // Shot A: sample .env | sanitized copy.
  await run('PasteShield: Open a Sample .env with Fake Secrets');
  await page.keyboard.press(MOD + '+A');
  await page.keyboard.press(MOD + '+Alt+C');
  await page.locator('.notification-toast', { hasText: 'Safe to paste into AI' }).waitFor({ timeout: 15000 });
  const masked = await page.evaluate(() => navigator.clipboard.readText());
  await run('File: New Untitled Text File');
  await run('View: Move Editor into Right Group');
  await setLanguage('Properties');
  await pasteText(masked);
  await page.keyboard.press(MOD + '+Home');
  const placeholders = [...new Set(masked.match(PLACEHOLDER) || [])];
  const shownA = await paneText(1);
  const statusA = await status.innerText();
  if (placeholders.length < SAMPLE_SECRETS.length) throw new Error('copy produced too few placeholders: ' + masked);
  if (!placeholders.every((p) => shownA.includes(p))) throw new Error('a placeholder is not visible in the masked pane');
  const leaked = SAMPLE_SECRETS.filter((s) => masked.includes(s) || shownA.includes(s));
  if (leaked.length) throw new Error('fake secret visible in the masked pane: ' + leaked.length + ' value(s)');
  if (!/PasteShield/.test(statusA)) throw new Error('status-bar item missing');
  await settle();
  await page.screenshot({ path: path.join(outDir, 'editor-copy-sanitized.png') });

  // Shot B: AI reply with placeholders | the same reply after Restore.
  await clearNotifications();
  await run('View: Close All Editor Groups', true);
  await page.getByRole('button', { name: "Don't Save" }).click();
  await page.locator('.editor-group-container .monaco-editor').first().waitFor({ state: 'detached' });
  const byPrefix = (prefix) => placeholders.find((p) => p.startsWith('<' + prefix)) || placeholders[0];
  const reply = [
    '// AI reply: load the config once and reuse the clients',
    "import OpenAI from 'openai';",
    "import { Pool } from 'pg';",
    "import { Octokit } from '@octokit/rest';",
    '',
    "export const openai = new OpenAI({ apiKey: '" + byPrefix('OPENAI') + "' });",
    "export const github = new Octokit({ auth: '" + byPrefix('GITHUB') + "' });",
    "export const db = new Pool({ connectionString: '" + byPrefix('DB') + "' });",
    "export const awsKeyId = '" + byPrefix('AWS') + "';",
    ''
  ].join('\n');
  for (const side of ['reply', 'restored']) {
    await run('File: New Untitled Text File');
    if (side === 'restored') await run('View: Move Editor into Right Group');
    await setLanguage('JavaScript');
    await pasteText(reply);
    if (side === 'restored') {
      await page.keyboard.press(MOD + '+A');
      await page.keyboard.press(MOD + '+Alt+R');
      await page.locator('.notification-toast', { hasText: 'Restored' }).waitFor({ timeout: 15000 });
      await page.waitForTimeout(500);
      await page.keyboard.press('Escape');
    }
    await page.keyboard.press(MOD + '+Home');
  }
  const shownReply = await paneText(0);
  const shownRestored = await paneText(1);
  if (!(shownReply.match(PLACEHOLDER) || []).length) throw new Error('reply pane shows no placeholder');
  if ((shownRestored.match(PLACEHOLDER) || []).length) throw new Error('restore left a placeholder behind');
  if (!SAMPLE_SECRETS.slice(0, 3).every((s) => shownRestored.includes(s))) throw new Error('restored pane lacks the fake values');
  await settle();
  await page.screenshot({ path: path.join(outDir, 'editor-restore-reply.png') });

  // Shot C: credential files from disk, their values drawn as dots.
  const [openai, aws, github, password] = SAMPLE_SECRETS;
  const files = {
    '.env': ['# Shop API, local development', 'OPENAI_API_KEY=' + openai, 'AWS_ACCESS_KEY_ID=' + aws, 'GITHUB_TOKEN=' + github,
      'DATABASE_URL=postgres://shop:' + password + '@localhost:5432/shop', '', 'PORT=3000', 'LOG_LEVEL=debug', ''].join('\n'),
    'appsettings.json': JSON.stringify({
      Logging: { LogLevel: { Default: 'Information' } },
      Database: { Host: 'localhost', Name: 'shop', Password: password },
      OpenAI: { Model: 'gpt-5', ApiKey: openai },
      GitHub: { Token: github }
    }, null, 2) + '\n'
  };
  const project = path.join(scratch, 'shop');
  fs.mkdirSync(project);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(project, name), text);
  page = await context.newPage();
  await page.goto(base + '/?folder=' + encodeURIComponent(project), { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator('.statusbar-item', { hasText: 'PasteShield' }).first().waitFor({ timeout: 60000 });
  await showEditorsOnly();
  for (const name of Object.keys(files)) {
    await page.keyboard.press(MOD + '+P');
    await page.locator('.quick-input-widget input').fill(name);
    await page.locator('.quick-input-list .monaco-list-row', { hasText: name }).first().waitFor();
    await page.keyboard.press('Enter');
    await page.locator('.tab', { hasText: name }).first().waitFor();
  }
  await run('View: Move Editor into Right Group');
  await settle();
  await clearNotifications();
  const painted = await page.evaluate((secrets) => {
    const spans = [...document.querySelectorAll('.view-line span span')];
    const parts = spans.filter((s) => s.textContent.length >= 6 && secrets.some((v) => v.includes(s.textContent)));
    return {
      hidden: parts.filter((s) => getComputedStyle(s).opacity === '0').length,
      visible: parts.filter((s) => getComputedStyle(s).opacity !== '0').length,
      dots: spans.filter((s) => getComputedStyle(s, '::before').content.includes('••••')).length
    };
  }, SAMPLE_SECRETS);
  if (painted.visible || !painted.hidden || painted.dots < 7) throw new Error('fake secrets are not all hidden: ' + JSON.stringify(painted));
  await page.screenshot({ path: path.join(outDir, 'editor-hide-on-screen.png') });
  console.log(JSON.stringify({ placeholders, status: statusA, painted, shots: ['editor-copy-sanitized.png', 'editor-restore-reply.png', 'editor-hide-on-screen.png'] }));
} catch (err) {
  const debug = path.join(outDir, 'listing-editor-demo-failure.png');
  for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: debug }).catch(() => {});
  console.error('screenshot of the failure: ' + debug);
  throw err;
} finally {
  await browser.close();
  const exited = new Promise((r) => server.once('exit', r));
  server.kill();
  await exited;
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
