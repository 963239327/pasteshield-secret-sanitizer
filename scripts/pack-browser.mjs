#!/usr/bin/env node
// Builds and audits the PasteShield browser extension (#65).
//
//   node scripts/pack-browser.mjs     dist/browser/{chromium,firefox}/ and dist/pasteshield-browser-<version>-<target>.zip
//
// One source: browser-extension/ plus the unchanged root sanitizer-core.js. The audit fails the build on remote or
// generated code, HTML sinks, broad host access, store limits and Firefox's manifest rules.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CHAT_MATCHES = ['https://chatgpt.com/*', 'https://chat.openai.com/*', 'https://claude.ai/*', 'https://gemini.google.com/*',
  'https://copilot.microsoft.com/*', 'https://copilot.com/*', 'https://www.perplexity.ai/*', 'https://chat.deepseek.com/*', 'https://grok.com/*', 'https://chat.mistral.ai/*'];
// the chat hosts let the install reach tabs that were already open (#119); the install warning is unchanged
export const HOST_PERMISSIONS = ['https://api.gumroad.com/*', ...CHAT_MATCHES];
// asked for one site at a time from the options page, never at install (#89)
export const OPTIONAL_HOST_PERMISSIONS = ['https://*/*', 'http://*/*'];
// activeTab: the toolbar popup reads the current tab's address (#120); it adds no install warning
export const PERMISSIONS = ['storage', 'scripting', 'activeTab'];
export const SITES_JS = 'custom-sites.js';
export const GECKO_ID = 'pasteshield@craftleaf-studio';
export const TARGETS = ['chromium', 'firefox'];
export const PAGE_WORLD_JS = 'page-clipboard.js';
// Store reviewers read a list of brands as keyword spam (L-0100): one, in the name, is the search phrase (#107)
const BRANDS_RE = /\b(?:ChatGPT|OpenAI|Claude|Anthropic|Gemini|Google|Copilot|Cursor)\b/gi;
const FORBIDDEN_JS = [
  [/\.innerHTML\b/, 'innerHTML'],
  [/\.outerHTML\s*=/, 'outerHTML assignment'],
  [/insertAdjacentHTML/, 'insertAdjacentHTML'],
  [/document\.write\s*\(/, 'document.write'],
  [/\beval\s*\(/, 'eval'],
  [/new\s+Function\s*\(/, 'new Function'],
  [/https?:\/\/[^'"\s]*\.js\b/, 'remote script URL']
];

/** The manifest shipped for a target; the repository copy is the Chromium one. */
export function manifestFor(base, target, version) {
  const m = JSON.parse(JSON.stringify(base));
  m.version = version;
  if (target === 'firefox') {
    // AMO caps names at 45 characters, so Firefox keeps a short name (#107)
    m.name = '__MSG_extNameFirefox__';
    // Firefox reads managed storage from policies.json and has no managed_schema key (#109)
    delete m.storage;
    m.background = { scripts: [SITES_JS, 'background.js'] };
    delete m.minimum_chrome_version;
    m.browser_specific_settings = {
      gecko: {
        id: GECKO_ID,
        strict_min_version: '140.0',
        // the only data that leaves: the licence key, sent to Gumroad when the user activates Pro
        data_collection_permissions: { required: ['none'], optional: ['authenticationInfo'] }
      }
    };
  }
  return m;
}

/** Files referenced by the manifest (icons, scripts, pages). */
export function referencedFiles(m) {
  const refs = new Set(Object.values(m.icons || {}));
  for (const p of Object.values((m.action && m.action.default_icon) || {})) refs.add(p);
  for (const cs of m.content_scripts) for (const js of cs.js || []) refs.add(js);
  if (m.background.service_worker) refs.add(m.background.service_worker);
  for (const s of m.background.scripts || []) refs.add(s);
  if (m.options_ui) refs.add(m.options_ui.page);
  if (m.action && m.action.default_popup) refs.add(m.action.default_popup);
  if (m.storage && m.storage.managed_schema) refs.add(m.storage.managed_schema);
  return [...refs];
}

const LOCALE_FILE_RE = /^_locales\/([^/]+)\/messages\.json$/;

/** Each packaged language's messages (#205): Map of locale to { key: text }. */
export function localeTexts(files) {
  const out = new Map();
  for (const [name, data] of files) {
    const locale = LOCALE_FILE_RE.exec(name);
    if (locale) out.set(locale[1], Object.fromEntries(Object.entries(JSON.parse(data.toString('utf8'))).map(([k, v]) => [k, v.message])));
  }
  return out;
}

/** A manifest string as a store shows it: `__MSG_key__` read from `texts`. */
export const resolveText = (value, texts) => value.replace(/__MSG_(\w+)__/g, (_all, key) => texts[key] || '');

const marks = (text) => String(text.match(/\{\d\}/g)?.sort() || '');

/** What each language lacks against the default one, and the store limits its name and description must keep (#205). */
export function localeProblems(m, target, files) {
  const problems = [];
  const all = localeTexts(files);
  const base = all.get(m.default_locale) || {};
  const nameMax = target === 'firefox' ? 45 : 75;
  for (const [locale, texts] of all.size ? all : [['manifest', {}]]) {
    const fail = (msg) => problems.push(`${target}: ${locale}: ${msg}`);
    for (const key of Object.keys(base)) if (!texts[key]) fail(`message ${key} is missing`);
    for (const [key, text] of Object.entries(texts)) {
      if (!(key in base)) fail(`message ${key} is not in ${m.default_locale}`);
      else if (marks(text) !== marks(base[key])) fail(`message ${key} has the values ${marks(text) || 'none'}, not ${marks(base[key]) || 'none'}`);
      // one undefined $name$ stops Chrome from loading the extension; values are written {1}
      if (text.includes('$')) fail(`message ${key} holds a $`);
    }
    const name = resolveText(m.name, texts);
    const description = resolveText(m.description, texts);
    if (!name || !description) fail('name or description is empty');
    if (name.length > nameMax) fail(`name is ${name.length} characters (max ${nameMax})`);
    if (description.length > 132) fail(`description is ${description.length} characters (max 132)`);
    const brands = (name + ' ' + description).match(BRANDS_RE) || [];
    if (brands.length > 1) fail(`name and description name ${brands.length} brands (max 1, store keyword-spam rule)`);
  }
  return problems;
}

/** Problems that stop a release; `files` maps package paths to their contents. */
export function audit(m, target, files, version) {
  const problems = [];
  const fail = (msg) => problems.push(`${target}: ${msg}`);
  if (m.manifest_version !== 3) fail('manifest_version must be 3');
  if (m.version !== version) fail(`version ${m.version} differs from package.json ${version}`);
  problems.push(...localeProblems(m, target, files));
  const json = JSON.stringify(m);
  if (/<all_urls>|\*:\/\/\*\//.test(json)) fail('broad host access');
  for (const p of m.permissions || []) if (!PERMISSIONS.includes(p)) fail(`unexpected permission ${p}`);
  for (const h of m.host_permissions || []) if (!HOST_PERMISSIONS.includes(h)) fail(`unexpected host permission ${h}`);
  for (const h of m.optional_host_permissions || []) if (!OPTIONAL_HOST_PERMISSIONS.includes(h)) fail(`unexpected optional host permission ${h}`);
  for (const cs of m.content_scripts) for (const u of cs.matches) if (!CHAT_MATCHES.includes(u)) fail(`unexpected content script match ${u}`);
  // the page's own world must never load the engine or the vault (#79)
  for (const cs of m.content_scripts) if (cs.world === 'MAIN' && String(cs.js) !== PAGE_WORLD_JS) fail(`only ${PAGE_WORLD_JS} may run in the page world`);
  for (const ref of referencedFiles(m)) if (!files.has(ref)) fail(`missing ${ref}`);
  // the background worker and the options page load the sites helper themselves (#89)
  if (!files.has(SITES_JS)) fail(`missing ${SITES_JS}`);
  // Edge Add-ons offers listing languages only from the package's locales (#65)
  if (!m.default_locale || !files.has(`_locales/${m.default_locale}/messages.json`)) fail('default_locale and its _locales messages.json required');
  for (const [name, data] of files) {
    const text = data.toString('utf8');
    if (name.endsWith('.js')) {
      for (const [re, what] of FORBIDDEN_JS) if (re.test(text)) fail(`${name} uses ${what}`);
    } else if (name.endsWith('.html')) {
      if (/<script(?![^>]*\ssrc="[\w./-]+")[^>]*>/i.test(text)) fail(`${name} has an inline or remote script`);
    }
  }
  if (target === 'firefox') {
    const gecko = (m.browser_specific_settings || {}).gecko || {};
    if (!gecko.id) fail('gecko id missing');
    if (gecko.strict_min_version !== '140.0') fail('strict_min_version must be 140.0');
    if (!gecko.data_collection_permissions || String(gecko.data_collection_permissions.required) !== 'none') fail('data_collection_permissions.required must be ["none"]');
    if (m.background.service_worker || !m.background.scripts) fail('background must use scripts');
  }
  return problems;
}

// The privacy policy names every permission and host the package asks for, with its reason (#160). The AMO text in
// STORE_LISTING.md is the copy kept here; the public privacy page carries the same list.
export const CHAT_SITES_TERM = 'supported AI chat sites';
export const POLICY_TERMS = {
  storage: 'storage', scripting: 'scripting', activeTab: 'activeTab', 'https://api.gumroad.com/*': 'api.gumroad.com',
  'https://*/*': 'Access to sites you add yourself', 'http://*/*': 'Access to sites you add yourself'
};

/** The privacy policy text kept in the repository ('' when it is missing). */
export function policyText(root) {
  const file = path.join(root, 'browser-extension', 'STORE_LISTING.md');
  const listing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const found = /<!-- amo-privacy-policy -->([\s\S]*?)<!-- \/amo-privacy-policy -->/.exec(listing);
  return found ? found[1] : '';
}

/** A permission or host the manifest asks for that the privacy policy does not explain. */
export function policyProblems(m, target, policy) {
  const problems = new Set();
  for (const ask of [...(m.permissions || []), ...(m.host_permissions || []), ...(m.optional_host_permissions || [])]) {
    const term = CHAT_MATCHES.includes(ask) ? CHAT_SITES_TERM : POLICY_TERMS[ask];
    if (!term || !policy.includes(term)) problems.add(`${target}: the privacy policy does not explain ${CHAT_MATCHES.includes(ask) ? 'the AI chat sites' : ask}`);
  }
  return [...problems];
}

/** A ZIP archive (deflate, fixed 1980-01-01 timestamps, so a rebuild is byte-identical). */
export function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.from(data);
    const packed = zlib.deflateRawSync(raw, { level: 9 });
    const crc = zlib.crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, packed);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

/** Package files for one target: browser-extension/src, the shared engine and the target's manifest. */
export function packageFiles(root, target, version) {
  const src = path.join(root, 'browser-extension', 'src');
  const files = new Map();
  const walk = (dir, prefix) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = prefix + ent.name;
      if (ent.isDirectory()) walk(path.join(dir, ent.name), rel + '/');
      else files.set(rel, fs.readFileSync(path.join(dir, ent.name)));
    }
  };
  walk(src, '');
  files.set('sanitizer-core.js', fs.readFileSync(path.join(root, 'sanitizer-core.js')));
  const base = JSON.parse(fs.readFileSync(path.join(root, 'browser-extension', 'manifest.json'), 'utf8'));
  const manifest = manifestFor(base, target, version);
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  return { manifest, files };
}

/** The reproducible ZIP of a package's files, in name order. */
export const zipFiles = (files) => zip([...files].sort((a, b) => a[0].localeCompare(b[0])).map(([name, data]) => ({ name, data })));

/** Builds every target into `out`; returns { version, results: [{ target, dir, zip, problems }] }. */
export function build(root = ROOT, out = path.join(root, 'dist')) {
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const results = [];
  const policy = policyText(root);
  for (const target of TARGETS) {
    const { manifest, files } = packageFiles(root, target, version);
    const problems = audit(manifest, target, files, version).concat(policyProblems(manifest, target, policy));
    const dir = path.join(out, 'browser', target);
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [name, data] of files) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), data);
    }
    const zipPath = path.join(out, `pasteshield-browser-${version}-${target}.zip`);
    fs.writeFileSync(zipPath, zipFiles(files));
    results.push({ target, dir, zip: zipPath, problems });
  }
  return { version, results };
}

/** CLI entry: prints each package and returns the exit code. */
export function main(root = ROOT, out, log = console.log) {
  const { results } = build(root, out);
  let code = 0;
  for (const r of results) {
    for (const p of r.problems) log(`✗ ${p}`);
    if (r.problems.length) code = 1;
    else log(`✓ ${path.relative(root, r.zip)}`);
  }
  return code;
}

/* node:coverage ignore next 3 */ // the tests call main() directly
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
