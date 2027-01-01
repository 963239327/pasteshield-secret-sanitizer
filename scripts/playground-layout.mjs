#!/usr/bin/env node
// Layout check for the PasteShield playground page (963239327/craftleaf-studio extensions/pasteshield/, #23).
// Muted headless Chromium at phone, landscape and desktop sizes, in English and Chinese: the page must not
// scroll sideways, and every header control must sit inside the viewport (and inside its scroll box), be at
// least 24×24 px, be the element hit at its centre and keep its label on one line. No visible element may
// run past the right edge of the screen unless it sits in a sideways scroller (#30). The 中文 / EN toggle is
// tapped and must switch the page to Chinese and set <html lang>, and back (#29); in both languages every text
// field needs an accessible name that is not its placeholder (#29). The browser extension section must give a Chrome,
// an Edge and a Firefox visitor exactly one primary button, theirs and first; store links must keep the visitor's
// utm_campaign, and every link in the section must answer 200 (#98). The hero's first primary button is the visitor's
// browser store on desktop Chrome and Edge, and the VS Code Marketplace on Firefox and phones (#116). After Restore
// the playground ends in a row whose Marketplace button sits fully on screen at every size and language, also
// without JS; its browser button goes to the visitor's store on desktop Chrome and Edge and is gone elsewhere (#152).
// In both languages the install steps start with `ext install <our id>` and search by that id, as a same-named
// extension ranks above ours for "PasteShield" (#167), and the copy has no package size or detector count (#168).
// It promises no absolute safety, and the sample it opens with is made up, comes out masked and restores (#177).
// In each language the plan cards, demo badges and buttons show no text of the other one: no plan name or bullet sits
// outside a data-lang pair, and every badge and button has Chinese text in Chinese (#195).
// In each language a visible Pro price comes with visible Solo and Team buttons; without a CNY checkout in the page's
// config the Chinese buttons say 美元付款 and no ¥ price shows (#199).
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

// Mobile emulation widens innerWidth to the content, so overflow is measured against the width we set.
function measure(vw) {
  const out = { scrollWidth: document.documentElement.scrollWidth, lang: document.documentElement.lang, controls: [], overflow: [], placeholders: [] };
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
  const scrolls = (el) => {
    for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
      if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(box).overflowX)) return true;
    }
    return false;
  };
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.right <= vw + 0.5 || el.closest('.sr-only')) continue;
    if (getComputedStyle(el).visibility === 'hidden' || scrolls(el)) continue;
    if (el.parentElement && el.parentElement.getBoundingClientRect().right > vw + 0.5) continue;
    out.overflow.push(`<${el.tagName.toLowerCase()}> "${el.textContent.trim().replace(/\s+/g, ' ').slice(0, 40)}" ends at ${Math.round(r.right)} px`);
  }
  for (const el of document.querySelectorAll('input[placeholder], textarea[placeholder]')) out.placeholders.push(el.placeholder);
  return out;
}

const USER_AGENTS = {
  chrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  firefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0'
};
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const HERO_FIRST = {
  chrome: 'https://chromewebstore.google.com/detail/ijnbemfmajeojenchanlfcjkgoaidnde',
  edge: 'https://microsoftedge.microsoft.com/addons/detail/ffeejigoapcghpmgmenjmkgomhljignc',
  firefox: 'https://marketplace.visualstudio.com/items',
  phone: 'https://marketplace.visualstudio.com/items'
};
const heroFirst = () => {
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const first = [...document.querySelectorAll('header .cta-row a.btn-primary')].find(visible);
  return first ? { href: first.href, text: first.innerText.trim().replace(/\s+/g, ' ') } : null;
};
const checkHero = (name, hero, expectName) => {
  if (!hero || !hero.href.startsWith(HERO_FIRST[name])) failures.push(`${name}: first hero primary button goes to ${hero && hero.href}, expected ${HERO_FIRST[name]}`);
  else if (expectName && !hero.text.includes(expectName)) failures.push(`${name}: hero browser button reads "${hero.text}", expected ${expectName}`);
  else if (new URL(hero.href).searchParams.get('utm_campaign') !== 'pasteshield-ph') failures.push(`${name}: hero button drops utm_campaign: ${hero.href}`);
};
const MARKETPLACE = 'https://marketplace.visualstudio.com/items?itemName=craftleaf-studio.pasteshield-ai-secret-sanitizer';
const playgroundEnd = (mp) => {
  const row = document.getElementById('pgNext');
  if (!row) return null;
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
  const market = [...row.querySelectorAll('a[href]')].find((a) => a.href.startsWith(mp) && visible(a));
  const browserBtn = document.getElementById('pgNextBrowser');
  return {
    ready: row.classList.contains('is-ready'),
    inPlayground: !!row.closest('#playground'),
    market: market ? box(market) : null,
    browser: browserBtn && visible(browserBtn) ? { href: browserBtn.href, text: browserBtn.innerText.trim() } : null,
    links: [...row.querySelectorAll('a[href^="http"]')].filter(visible).map((a) => ({ href: a.href, ...box(a) })),
    vw: document.documentElement.clientWidth,
    vh: window.innerHeight
  };
};
const checkPlaygroundEnd = (where, end, { afterRestore = true } = {}) => {
  if (!end) return failures.push(`${where}: no #pgNext row after the playground`);
  if (!end.inPlayground) failures.push(`${where}: #pgNext is outside #playground`);
  if (afterRestore && !end.ready) failures.push(`${where}: Restore did not mark the install row ready`);
  if (!end.market) return failures.push(`${where}: no visible Marketplace link (${MARKETPLACE}) in #pgNext`);
  const m = end.market;
  if (afterRestore && (m.left < 0 || m.right > end.vw || m.top < 0 || m.bottom > end.vh)) {
    failures.push(`${where}: Marketplace button after Restore is not fully on screen (${Math.round(m.left)},${Math.round(m.top)}–${Math.round(m.right)},${Math.round(m.bottom)} in ${end.vw}×${end.vh})`);
  }
  for (const l of end.links) if (l.left < 0 || l.right > end.vw) failures.push(`${where}: #pgNext link runs off the screen: ${l.href}`);
};
const restoreDemo = async (page) => {
  await page.locator('#runSanitizeBtn').click({ timeout: 3000 });
  await page.locator('#runRestoreBtn').click({ timeout: 3000 });
  await page.evaluate(async () => {
    // The page scrolls smoothly; on a busy machine that outlasts any fixed wait.
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    let last = -1;
    for (let still = 0, end = Date.now() + 4000; still < 15 && Date.now() < end; await frame()) {
      still = window.scrollY === last ? still + 1 : 0;
      last = window.scrollY;
    }
  });
};
const EXTENSION_ID = 'craftleaf-studio.pasteshield-ai-secret-sanitizer';
const checkCopy = (lang, { steps, text }) => {
  if (!steps.length || !steps[0].includes(`ext install ${EXTENSION_ID}`)) failures.push(`${lang}: the first install step is not ext install ${EXTENSION_ID}: "${steps[0]}"`);
  for (const step of steps) if (/search|搜索/i.test(step) && !step.includes(EXTENSION_ID)) failures.push(`${lang}: install step searches without the extension ID: "${step}"`);
  const stale = /\b\d+ ?KB (?:auditable|package)|安装包仅|\b\d+ (?:built-in|(?:secret |PII |& )*detectors)|\d+ ?大(?:核心|内置)|无供应链/i.exec(text);
  if (stale) failures.push(`${lang}: the copy states a package size, a detector count or a risk-free supply chain: "${stale[0]}"`);
  const promise = /never leak|zero[- ]leak|\b0 secrets\b|safe prompt|\bsafely\b|告别[^。]{0,12}误粘|可安全发给/i.exec(text);
  if (promise) failures.push(`${lang}: the copy promises that no secret can leak: "${promise[0]}"`);
};
const untranslated = (lang) => {
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const short = (el) => el.textContent.trim().replace(/\s+/g, ' ').slice(0, 60);
  const out = [];
  const plans = [...document.querySelectorAll('.price-card h3, .price-card li')];
  if (!plans.length) out.push('no plan names or bullets found');
  for (const el of plans) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (t.textContent.trim() && !t.parentElement.closest('[data-lang]')) { out.push(`plan text outside a data-lang pair: "${short(el)}"`); break; }
    }
    const shown = [...el.querySelectorAll('[data-lang]')].filter(visible).map((x) => x.dataset.lang);
    if (shown.length !== 1 || shown[0] !== lang) out.push(`plan text shows [${shown}]: "${short(el)}"`);
  }
  for (const el of document.querySelectorAll('.vault-counter, .step-badge, .price-tag span, button')) {
    if (!visible(el) || el.id === 'langToggleBtn') continue;
    const han = /\p{Script=Han}/u.test(el.innerText);
    if (/\p{L}/u.test(el.innerText) && han !== (lang === 'zh')) out.push(`label in the wrong language: "${el.innerText.trim()}"`);
  }
  return out;
};
const proCard = () => {
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const button = (id) => { const el = document.getElementById(id); return visible(el) ? { href: el.href, text: el.innerText.trim().replace(/\s+/g, ' ') } : null; };
  const price = document.getElementById('proPriceDisplay');
  const products = (window.CRAFTLEAF_MONETIZATION && window.CRAFTLEAF_MONETIZATION.products) || {};
  return {
    price: visible(price) ? price.innerText.trim().replace(/\s+/g, ' ') : '',
    card: price ? price.closest('.price-card').innerText : '',
    cny: !!(products.pasteShieldPro && products.pasteShieldPro.checkoutUrlZh),
    buttons: { Solo: button('buyProCheckoutBtn'), Team: button('buyTeamCheckoutBtn') }
  };
};
const checkProCard = (where, lang, { price, card, cny, buttons }) => {
  if (!price) return failures.push(`${where}: the Pro card shows no price`);
  for (const [name, b] of Object.entries(buttons)) {
    if (!b) failures.push(`${where}: the Pro card shows "${price}" but no ${name} buy button`);
    else if (!/^https:\/\//.test(b.href)) failures.push(`${where}: the ${name} buy button goes to "${b.href}"`);
    else if (lang === 'zh' && b.href.includes('gumroad.com') && !b.text.includes('美元付款')) failures.push(`${where}: the ${name} buy button does not say 美元付款: "${b.text}"`);
  }
  if (!cny && /[¥￥]/.test(card)) failures.push(`${where}: the Pro card shows a ¥ price without a CNY checkout: "${price}"`);
};
const checkSample = async (page, where) => {
  const v = await page.evaluate(() => Object.fromEntries(['rawInputArea', 'sanitizedOutputArea', 'restoreTestArea'].map((id) => [id, document.getElementById(id).value])));
  const secrets = [...v.rawInputArea.matchAll(/^[A-Z_]+(?:KEY|SECRET|TOKEN|PASSWORD)[A-Z_]*=(\S{8,})$/gm)].map((m) => m[1]);
  if (!/made-up/.test(v.rawInputArea)) failures.push(`${where}: the sample the playground opens with does not say it is made up`);
  if (!secrets.length) failures.push(`${where}: found no KEY=value secret in the opening sample`);
  for (const s of secrets) if (v.sanitizedOutputArea.includes(s) || v.restoreTestArea.includes(s)) failures.push(`${where}: a sample secret is still in the masked prompt or the simulated reply`);
  await page.locator('#runRestoreBtn').click({ timeout: 3000 });
  const restored = await page.evaluate(() => document.getElementById('restoreTestArea').value);
  if (!secrets.some((s) => restored.includes(s))) failures.push(`${where}: Restore did not put a sample value back`);
};
const links = new Set();
const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
const failures = [];
try {
  for (const [width, height] of SIZES) {
    const phone = width < 700;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone });
    await context.route(/umami|google-analytics|googletagmanager|gameanalytics|\/api\/send/, (route) => route.abort());
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'load' });
    await checkSample(page, `${width}×${height}`).catch((e) => failures.push(`${width}×${height}: cannot run the opening sample (${e.message.split('\n')[0]})`));
    for (const lang of ['en', 'zh']) {
      if (lang === 'zh') {
        await page.locator('#langToggleBtn').click({ timeout: 3000 }).catch((e) => failures.push(`${width}×${height}: cannot tap 中文 / EN (${e.message.split('\n')[0]})`));
        if (!(await page.evaluate(() => document.body.classList.contains('lang-zh')))) {
          failures.push(`${width}×${height}: 中文 / EN did not switch the page to Chinese`);
          continue;
        }
      }
      if (width === SIZES[0][0]) {
        checkCopy(lang, await page.evaluate((l) => ({
          steps: [...document.querySelectorAll(`.info-card ol[data-lang="${l}"] > li`)].map((li) => li.textContent.trim().replace(/\s+/g, ' ')),
          text: document.body.innerText
        }), lang));
      }
      const m = await page.evaluate(measure, width);
      for (const u of await page.evaluate(untranslated, lang)) failures.push(`${width}×${height} ${lang}: ${u}`);
      const where = `${width}×${height} ${lang}`;
      checkProCard(where, lang, await page.evaluate(proCard));
      await restoreDemo(page).catch((e) => failures.push(`${where}: cannot run the playground (${e.message.split('\n')[0]})`));
      checkPlaygroundEnd(where, await page.evaluate(playgroundEnd, MARKETPLACE));
      if (m.scrollWidth > width) failures.push(`${where}: page scrolls sideways (${m.scrollWidth} > ${width})`);
      for (const c of m.controls) failures.push(`${where}: ${c}`);
      for (const o of m.overflow) failures.push(`${where}: runs off the screen: ${o}`);
      if (!m.lang.startsWith(lang)) failures.push(`${where}: <html lang="${m.lang}">`);
      for (const line of (await page.locator('body').ariaSnapshot()).split('\n')) {
        const box = /^\s*- textbox(?: "((?:[^"\\]|\\.)*)")?/.exec(line);
        if (!box) continue;
        if (!box[1]) failures.push(`${where}: text field with no accessible name: ${line.trim().slice(0, 60)}`);
        else if (m.placeholders.includes(box[1])) failures.push(`${where}: text field named only by its placeholder "${box[1]}"`);
      }
    }
    await page.locator('#langToggleBtn').click({ timeout: 3000 }).catch(() => {});
    const back = await page.evaluate(() => document.documentElement.lang);
    if (back !== 'en') failures.push(`${width}×${height}: <html lang="${back}"> after switching back to English`);
    await context.close();
  }
  const PH = 'pasteshield-ph';
  for (const [name, ua] of Object.entries(USER_AGENTS)) {
    const context = await browser.newContext({ userAgent: ua, viewport: { width: 1280, height: 800 } });
    await context.route(/umami|google-analytics|googletagmanager|gameanalytics|\/api\/send/, (route) => route.abort());
    const page = await context.newPage();
    const tagged = new URL(url);
    tagged.searchParams.set('utm_source', 'producthunt');
    tagged.searchParams.set('utm_campaign', PH);
    await page.goto(tagged.href, { waitUntil: 'load' });
    checkHero(name, await page.evaluate(heroFirst), { chrome: 'Chrome', edge: 'Edge' }[name]);
    const s = await page.evaluate(() => {
      const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      const buttons = [...document.querySelectorAll('#browserExtCta a[data-browser]')];
      return {
        primary: buttons.filter((b) => b.classList.contains('btn-primary') && visible(b)).map((b) => b.dataset.browser),
        first: buttons.length ? buttons[0].parentElement.firstElementChild.dataset.browser : null,
        stores: [...document.querySelectorAll('a[data-store-link]')].map((a) => a.href),
        links: [...document.querySelectorAll('#browser-extension a[href^="http"]')].map((a) => a.href)
      };
    });
    if (s.primary.length !== 1 || s.primary[0] !== name || s.first !== name) {
      failures.push(`${name}: browser extension primary button(s) [${s.primary}] (first: ${s.first}), expected only ${name}, first`);
    }
    const end = await page.evaluate(playgroundEnd, MARKETPLACE);
    checkPlaygroundEnd(`${name} UA`, end, { afterRestore: false });
    const wantBrowser = { chrome: HERO_FIRST.chrome, edge: HERO_FIRST.edge }[name];
    if (wantBrowser ? !(end && end.browser && end.browser.href.startsWith(wantBrowser) && end.browser.text.includes(name === 'edge' ? 'Edge' : 'Chrome')) : end && end.browser) {
      failures.push(`${name}: playground browser button is ${end && end.browser ? end.browser.href : 'missing'}, expected ${wantBrowser || 'none'}`);
    }
    if (end) end.links.forEach((l) => links.add(l.href.replace(/[?&]utm_.*$/, '')));
    for (const href of s.stores) if (new URL(href).searchParams.get('utm_campaign') !== PH) failures.push(`${name}: store link drops utm_campaign: ${href}`);
    if (!s.stores.length) failures.push(`${name}: no store link carries data-store-link`);
    s.links.forEach((href) => links.add(href));
    await context.close();
  }
  {
    const context = await browser.newContext({ userAgent: PHONE_UA, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await context.route(/umami|google-analytics|googletagmanager|gameanalytics|\/api\/send/, (route) => route.abort());
    const page = await context.newPage();
    await page.goto(url + (url.includes('?') ? '&' : '?') + 'utm_source=producthunt&utm_campaign=pasteshield-ph', { waitUntil: 'load' });
    checkHero('phone', await page.evaluate(heroFirst));
    const end = await page.evaluate(playgroundEnd, MARKETPLACE);
    if (end && end.browser) failures.push(`phone: playground shows a desktop browser store button (${end.browser.href})`);
    await context.close();
  }
  {
    const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'load' });
    checkPlaygroundEnd('390 no JS', await page.evaluate(playgroundEnd, MARKETPLACE), { afterRestore: false });
    await context.close();
  }
} finally {
  await browser.close();
}

for (const href of links) {
  const res = await fetch(href, { redirect: 'follow', headers: { 'user-agent': USER_AGENTS.chrome } }).catch((e) => ({ status: e.message }));
  if (res.status !== 200) failures.push(`store link: ${href} answers ${res.status}`);
  if (res.body) await res.body.cancel();
}

if (failures.length) {
  console.error(`❌ playground layout: ${failures.length} problem(s) on ${url}\n  ` + failures.join('\n  '));
  process.exit(1);
}
console.log(`✅ playground layout: header fits, nothing runs off the screen and every text field is named at ${SIZES.map((s) => s.join('×')).join(', ')} in English and Chinese; the hero and the browser extension section give Chrome, Edge, Firefox and phones their own first button and its ${links.size} links answer 200; after Restore the Marketplace button is on screen, also without JS (${url})`);
