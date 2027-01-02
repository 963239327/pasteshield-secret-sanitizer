#!/usr/bin/env node
// Release tooling for PasteShield (issue #4). One version lives in many files; this script keeps them in step
// and builds every release asset, so a pushed tag can publish with no manual build or upload.
//
//   node scripts/release.mjs check [--tag v1.2.3]   fail when any version differs (or differs from the tag)
//   node scripts/release.mjs bump 1.2.3             write a new version everywhere, plus a CHANGELOG stub
//   node scripts/release.mjs build [--tag v1.2.3] [--no-vsix]
//        dist/pasteshield-ai-secret-sanitizer-<v>.vsix   (VS Code Marketplace, Open VSX, GitHub Release)
//        dist/pasteshield-secret-sanitizer.mcpb          (GitHub Release, MCP registry)
//        dist/server.json                                (MCP registry, with the .mcpb SHA-256)
//        dist/release-notes.md                           (the CHANGELOG entry)
//        dist/pasteshield-browser-extension-chromium.zip (GitHub Release: the browser extension to load unpacked, #98)
//        dist/pasteshield-browser-<v>-{chromium,firefox}.zip and dist/browser/ (as npm run pack:browser)
//
// The .mcpb is an uncompressed zip with fixed timestamps, so the same sources always give the same SHA-256.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as packBrowser } from './pack-browser.mjs';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_URL = 'https://github.com/963239327/pasteshield-secret-sanitizer';
export const VSCE = '@vscode/vsce@4.1.1';
export const MCPB_NAME = 'pasteshield-secret-sanitizer.mcpb';
// The Chromium store package under a version-free name, so releases/latest/download/ links never move (#98)
export const BROWSER_ZIP = 'pasteshield-browser-extension-chromium.zip';
export const MCPB_FILES = ['package.json', 'sanitizer-core.js', 'LICENSE', 'README.md', 'bin/pasteshield-mcp.js', 'bin/pasteshield-cli.js',
  'bin/editor-recommendation.js', 'bin/git-diff.js'];
export const VSIX_FILES = ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE.txt', 'icon.png', 'extension.js',
  'walkthrough/mask.md', 'walkthrough/restore.md', 'walkthrough/scan.md', 'walkthrough/chat.md',
  'walkthrough/browser.md', 'walkthrough/mcp.md', 'walkthrough/agents.md', 'mcp-config.js', 'agent-hooks.js'];
const SEMVER = '(\\d+\\.\\d+\\.\\d+)';

export const vsixName = (version) => `pasteshield-ai-secret-sanitizer-${version}.vsix`;
export const mcpbUrl = (version) => `${REPO_URL}/releases/download/v${version}/${MCPB_NAME}`;
export const BROWSER_ZIP_URL = `${REPO_URL}/releases/latest/download/${BROWSER_ZIP}`;

/** Every place that names the release version: a file and a regex whose first group is the version. */
export const VERSION_SITES = [
  { file: 'package.json', re: new RegExp(`^  "version": "${SEMVER}"`, 'm') },
  // committed lockfile (awesome-codex-plugins, #100): its own version and the root package entry, not dependencies
  { file: 'package-lock.json', re: new RegExp(`^  "version": "${SEMVER}"`, 'm') },
  { file: 'package-lock.json', re: new RegExp(`^    "": \\{\\n      "name": "pasteshield",\\n      "version": "${SEMVER}"`, 'm') },
  { file: 'sanitizer-core.js', re: new RegExp(`VERSION: '${SEMVER}'`) },
  { file: 'README.md', re: new RegExp(`v${SEMVER}_(?:Live|Active)`, 'g') },
  // download links name the tag, never releases/latest, so a shipped link keeps working (#31);
  // the CLI and the README's top links point at the stores instead (#144)
  { file: 'README.md', re: new RegExp(`pasteshield-ai-secret-sanitizer-${SEMVER}\\.vsix`, 'g') },
  { file: 'README.md', re: new RegExp(`/releases/download/v${SEMVER}/`, 'g') },
  { file: 'server.json', re: new RegExp(`^  "version": "${SEMVER}"`, 'm') },
  { file: 'server.json', re: new RegExp(`/releases/download/v${SEMVER}/`) },
  { file: 'mcpb/manifest.json', re: new RegExp(`^  "version": "${SEMVER}"`, 'm') },
  { file: 'browser-extension/manifest.json', re: new RegExp(`^  "version": "${SEMVER}"`, 'm') },
  // Claude Code keeps plugin users on their cached copy until this string changes (#64)
  { file: '.claude-plugin/plugin.json', re: new RegExp(`^  "version": "${SEMVER}"`, 'm') },
  // agent plugin manifests (Gemini CLI gallery #73, Agent Plugins / awesome-copilot #74, Cursor #75)
  { file: 'gemini-extension.json', re: new RegExp(`^  "version": "${SEMVER}"`, 'm') },
  { file: 'plugin.json', re: new RegExp(`^  "version": "${SEMVER}"`, 'm') },
  { file: '.cursor-plugin/plugin.json', re: new RegExp(`^  "version": "${SEMVER}"`, 'm') },
  { file: 'vscode-extension/package.json', re: new RegExp(`^  "version": "${SEMVER}"`, 'm') },
  { file: 'vscode-extension/CHANGELOG.md', re: new RegExp(`^## \\[${SEMVER}\\]`, 'm') }
];

const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');

/** All versions found, as { file, version } rows; a site with no match gives version null. */
export function findVersions(root = ROOT) {
  const rows = [];
  for (const site of VERSION_SITES) {
    const text = read(root, site.file);
    const re = new RegExp(site.re.source, site.re.flags.includes('g') ? site.re.flags : site.re.flags + 'g');
    const found = [...text.matchAll(re)].map((m) => m[1]);
    if (!found.length) rows.push({ file: site.file, pattern: site.re.source, version: null });
    // the CHANGELOG keeps older entries; only its newest one must match
    for (const version of site.file.endsWith('CHANGELOG.md') ? found.slice(0, 1) : found) rows.push({ file: site.file, pattern: site.re.source, version });
  }
  return rows;
}

/** Problems that stop a release: versions that disagree with package.json or with the tag. */
export function checkVersions(root = ROOT, tag) {
  const rows = findVersions(root);
  const expected = tag ? tag.replace(/^v/, '') : JSON.parse(read(root, 'package.json')).version;
  const problems = rows
    .filter((r) => r.version !== expected)
    .map((r) => `${r.file}: ${r.version === null ? 'no version found' : r.version} (expected ${expected}; /${r.pattern}/)`);
  if (tag && !/^v\d+\.\d+\.\d+$/.test(tag)) problems.unshift(`tag ${tag} is not v<major>.<minor>.<patch>`);
  return { version: expected, problems };
}

/** Writes `next` into every version site and adds a CHANGELOG stub when the entry is missing. */
export function bumpVersion(next, root = ROOT, today = new Date().toISOString().slice(0, 10)) {
  if (!/^\d+\.\d+\.\d+$/.test(next)) throw new Error(`not a version: ${next}`);
  const files = [...new Set(VERSION_SITES.map((s) => s.file))];
  for (const file of files) {
    let text = read(root, file);
    if (file.endsWith('CHANGELOG.md')) {
      if (!text.includes(`## [${next}]`)) {
        text = text.replace(/^## \[/m, `## [${next}] - ${today}\n\n### Fixed\n- TODO: describe the changes in ${next}.\n\n## [`);
      }
    } else {
      for (const site of VERSION_SITES.filter((s) => s.file === file)) {
        const re = new RegExp(site.re.source, site.re.flags.includes('g') ? site.re.flags : site.re.flags + 'g');
        text = text.replace(re, (whole, old) => whole.replace(old, next));
      }
    }
    fs.writeFileSync(path.join(root, file), text);
  }
  fs.writeFileSync(path.join(root, 'server.json'), serverJson(root, next, sha256(buildMcpb(root, next))));
  return checkVersions(root);
}

/** The CHANGELOG entry for `version`, without its heading. */
export function releaseNotes(version, root = ROOT) {
  const text = read(root, 'vscode-extension/CHANGELOG.md');
  const start = text.indexOf(`## [${version}]`);
  if (start === -1) throw new Error(`vscode-extension/CHANGELOG.md has no entry for ${version}`);
  const bodyStart = text.indexOf('\n', start) + 1;
  const next = text.indexOf('\n## [', bodyStart);
  return text.slice(bodyStart, next === -1 ? undefined : next).trim() + '\n';
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** An uncompressed zip of [name, Buffer] entries, every entry dated 1980-01-01, so the bytes are reproducible. */
export function zipStore(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10); // time 00:00
    local.writeUInt16LE(0x21, 12); // date 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4); // made by: Unix, zip 2.0
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // -rw-r--r--
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** The .mcpb bundle: mcpb/manifest.json at the top, then the server's own files. */
export function buildMcpb(root = ROOT, version) {
  const manifest = JSON.parse(read(root, 'mcpb/manifest.json'));
  if (version) manifest.version = version;
  return zipStore([
    ['manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n')],
    ...MCPB_FILES.map((f) => [f, fs.readFileSync(path.join(root, f))])
  ]);
}

/** server.json for the MCP registry, pointing at this version's release asset and, once listed, its npm package (#12). */
export function serverJson(root, version, mcpbSha) {
  const server = JSON.parse(read(root, 'server.json'));
  server.version = version;
  for (const pkg of server.packages) {
    if (pkg.registryType === 'mcpb') Object.assign(pkg, { identifier: mcpbUrl(version), fileSha256: mcpbSha });
    if (pkg.registryType === 'npm') pkg.version = version;
  }
  return JSON.stringify(server, null, 2) + '\n';
}

/** Copies the extension with the real core (instead of the repo's re-export shim) and packages it with vsce. */
export function buildVsix(root, version, dist, run = spawnSync) {
  const stage = path.join(dist, 'vsix-src');
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  for (const f of VSIX_FILES) {
    fs.mkdirSync(path.dirname(path.join(stage, f)), { recursive: true });
    fs.copyFileSync(path.join(root, 'vscode-extension', f), path.join(stage, f));
  }
  fs.copyFileSync(path.join(root, 'sanitizer-core.js'), path.join(stage, 'sanitizer-core.js'));
  // vscode-extension/editor-recommendation.js and git-diff.js are shims for the CLI's copies (#146, #219)
  fs.copyFileSync(path.join(root, 'bin/editor-recommendation.js'), path.join(stage, 'editor-recommendation.js'));
  fs.writeFileSync(path.join(stage, 'git-diff.js'), read(root, 'bin/git-diff.js').replace("require('../sanitizer-core')", "require('./sanitizer-core')"));
  const out = path.join(dist, vsixName(version));
  const res = run('npx', ['-y', VSCE, 'package', '--no-dependencies', '--out', out], { cwd: stage, stdio: 'inherit' });
  if (res.status !== 0) throw new Error(`vsce package failed (exit ${res.status})`);
  fs.rmSync(stage, { recursive: true, force: true });
  return out;
}

export function build({ root = ROOT, tag, vsix = true } = {}) {
  const { version, problems } = checkVersions(root, tag);
  if (problems.length) throw new Error('versions disagree:\n  ' + problems.join('\n  '));
  const dist = path.join(root, 'dist');
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(dist, { recursive: true });
  const mcpb = buildMcpb(root);
  fs.writeFileSync(path.join(dist, MCPB_NAME), mcpb);
  fs.writeFileSync(path.join(dist, 'server.json'), serverJson(root, version, sha256(mcpb)));
  fs.writeFileSync(path.join(dist, 'release-notes.md'), releaseNotes(version, root));
  const browser = packBrowser(root, dist).results;
  const audit = browser.flatMap((r) => r.problems);
  if (audit.length) throw new Error('browser extension audit failed:\n  ' + audit.join('\n  '));
  fs.copyFileSync(browser.find((r) => r.target === 'chromium').zip, path.join(dist, BROWSER_ZIP));
  if (vsix) buildVsix(root, version, dist);
  return { version, dist, mcpbSha256: sha256(mcpb) };
}

export function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  const opt = (name) => {
    const i = rest.indexOf(name);
    return i === -1 ? undefined : rest[i + 1];
  };
  if (cmd === 'check') {
    const { version, problems } = checkVersions(ROOT, opt('--tag'));
    if (problems.length) {
      console.error('❌ versions disagree:\n  ' + problems.join('\n  '));
      return 1;
    }
    console.log(`✅ every version site says ${version}`);
    return 0;
  }
  if (cmd === 'bump') {
    const { problems } = bumpVersion(rest[0]);
    console.log(problems.length ? problems.join('\n') : `✅ bumped to ${rest[0]}; fill in the CHANGELOG entry`);
    return problems.length ? 1 : 0;
  }
  if (cmd === 'build') {
    const res = build({ tag: opt('--tag'), vsix: !rest.includes('--no-vsix') });
    console.log(`✅ built ${res.version} in ${path.relative(ROOT, res.dist)} (mcpb sha256 ${res.mcpbSha256})`);
    return 0;
  }
  console.error('usage: node scripts/release.mjs check [--tag vX.Y.Z] | bump X.Y.Z | build [--tag vX.Y.Z] [--no-vsix]');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
