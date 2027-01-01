#!/usr/bin/env node
// Sends the browser extension's packed zips to the stores for review (#65), as RedacStep's release:stores does:
// Firefox Add-ons by the AMO API v5 (upload, AMO's validation, a new version with the reviewer notes), Edge Add-ons by
// the Update API v1.1 (draft package, submission with the certification notes; only once a first version is
// published, Studio HQ L-0095) and the Chrome Web Store by API v2 (upload, publish, the submitted revision read back).
//
//   npm run pack:browser && npm run release:stores -- --dry-run      the plan; nothing is sent
//   npm run release:stores                                             every store, from the release tag
//   npm run release:stores -- --store=firefox --store=edge             some stores only
//   npm run release:stores -- --force                                  send a package the store already has
//   npm run release:stores -- --store=firefox --listing               no package: the AMO listing's icon, tags and captions
//
// browser-extension/stores.json keeps the store IDs and what each store last received: the version and a hash of the
// package with its version blanked. A store whose package did not change is skipped, so a release that only touched
// the editor extension or the CLI does not restart a store review. A store that refuses does not stop the others.
// The credentials are Studio HQ's (`cd ~/StudioHQ && npm run creds`); none is printed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, GECKO_ID, packageFiles, zipFiles } from './pack-browser.mjs';

const CWS_API = 'https://chromewebstore.googleapis.com';
const EDGE_API = 'https://api.addons.microsoftedge.microsoft.com';
const AMO_API = 'https://addons.mozilla.org/api/v5';
export const STORES_FILE = path.join('browser-extension', 'stores.json');
const LISTING_FILE = path.join('browser-extension', 'STORE_LISTING.md');
const AMO_ADDON = `${AMO_API}/addons/addon/${encodeURIComponent(GECKO_ID)}`;
const AMO_ICON = path.join('browser-extension', 'src', 'icons', 'icon-128.png');
// store → package target and Studio HQ credential id
export const STORES = {
  firefox: { target: 'firefox', cred: 'amo', notes: 'amo-reviewer-notes' },
  edge: { target: 'chromium', cred: 'edge', notes: 'edge-certification-notes' },
  chrome: { target: 'chromium', cred: 'cws', notes: null },
};

/**
 * The package as the stores see it apart from its version: names and contents with the version blanked, hashed.
 * Not the ZIP itself: deflate output differs between machines (macOS arm64 and CI's Linux disagreed).
 */
export function contentHash(root, target) {
  const hash = crypto.createHash('sha256');
  const files = [...packageFiles(root, target, '0.0.0').files].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [name, data] of files) hash.update(`${name}\0${data.length}\0`).update(data);
  return hash.digest('hex');
}

/** The text between `<!-- name -->` and `<!-- /name -->` in STORE_LISTING.md, `{version}` filled in. */
export function notesFor(listing, name, version) {
  const open = `<!-- ${name} -->`;
  const start = listing.indexOf(open);
  if (start < 0) throw new Error(`${LISTING_FILE} has no ${open} block.`);
  return listing.slice(start + open.length, listing.indexOf(`<!-- /${name} -->`)).trim().replaceAll('{version}', version);
}

/** Version, zip bytes and hash per store; fails on a missing or stale zip (run npm run pack:browser). */
export function releaseInputs(root = ROOT, ids = Object.keys(STORES)) {
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const listing = fs.readFileSync(path.join(root, LISTING_FILE), 'utf8');
  const record = JSON.parse(fs.readFileSync(path.join(root, STORES_FILE), 'utf8'));
  const inputs = {};
  for (const id of ids) {
    const { target, notes } = STORES[id];
    const zip = path.join(root, 'dist', `pasteshield-browser-${version}-${target}.zip`);
    const bytes = fs.existsSync(zip) ? fs.readFileSync(zip) : null;
    if (!bytes || !bytes.equals(zipFiles(packageFiles(root, target, version).files))) {
      throw new Error(`${path.relative(root, zip)} is missing or stale: run npm run pack:browser first.`);
    }
    inputs[id] = { version, zip, bytes, hash: contentHash(root, target), notes: notes ? notesFor(listing, notes, version) : '', store: record[id] };
  }
  return { version, record, inputs };
}

async function call(fetchImpl, url, init = {}) {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(60_000) });
  const text = await res.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch (_e) {}
  return { status: res.status, body, location: res.headers.get('location') };
}

const refused = (store, what, res) => new Error(`${store}: ${what} (HTTP ${res.status}) ${JSON.stringify(res.body).slice(0, 400)}`);

/** Asks until `check` answers something, for at most polls × pollMs (a store normally takes seconds). */
async function poll(check, d, what) {
  for (let i = 0; i < d.polls; i++) {
    const done = await check();
    if (done) return done;
    await d.sleep(d.pollMs);
  }
  throw new Error(`${what}: still in progress after ${Math.round((d.polls * d.pollMs) / 1000)} s`);
}

async function releaseFirefox(inp, values, d) {
  const auth = () => ({ Authorization: d.creds.amoAuthorization(values) }); // a JWT lives one minute: one per request
  const form = new FormData();
  form.append('upload', new Blob([inp.bytes], { type: 'application/zip' }), path.basename(inp.zip));
  form.append('channel', 'listed');
  const up = await call(d.fetch, `${AMO_API}/addons/upload/`, { method: 'POST', headers: auth(), body: form });
  if (up.status !== 201 || !up.body.uuid) throw refused('Firefox Add-ons', 'upload refused', up);
  // AMO runs its linter on the upload: an invalid file is refused with the linter's messages
  const checked = await poll(async () => {
    const st = await call(d.fetch, `${AMO_API}/addons/upload/${up.body.uuid}/`, { headers: auth() });
    if (st.status !== 200) throw refused('Firefox Add-ons', 'upload check failed', st);
    return st.body.processed && st.body;
  }, d, 'Firefox Add-ons validation');
  if (!checked.valid) throw refused('Firefox Add-ons', 'validation failed', { status: 200, body: checked.validation });
  const version = { upload: up.body.uuid, compatibility: ['firefox'], approval_notes: inp.notes };
  const made = await call(d.fetch, `${AMO_ADDON}/versions/`, { method: 'POST', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify(version) });
  if (made.status !== 201) throw refused('Firefox Add-ons', 'new version refused', made);
  const back = await call(d.fetch, `${AMO_ADDON}/versions/${inp.version}/`, { headers: auth() });
  if (back.status !== 200 || back.body.version !== inp.version) throw refused('Firefox Add-ons', `no version ${inp.version} after the upload`, back);
  return `Firefox Add-ons: ${inp.version} ${back.body.file.status}`;
}

/** What the AMO listing (`body`) lacks of `look`; the path of an uploaded icon holds addon_icons, Mozilla's default does not. */
function amoLacks(body, look) {
  const shots = [...(body.previews || [])].sort((a, b) => a.position - b.position);
  if (shots.length !== look.captions.length) throw new Error(`Firefox Add-ons: ${shots.length} screenshots on the listing, ${look.captions.length} captions in ${LISTING_FILE}`);
  return {
    tags: [...body.tags].sort().join() !== [...look.tags].sort().join(),
    icon: !/\/addon_icons\//.test(body.icon_url),
    captions: look.captions.map((text, i) => ({ id: shots[i].id, text, now: (shots[i].caption || {})['en-US'] })).filter((c) => c.now !== c.text),
  };
}

/**
 * Sets the tags, icon and screenshot captions the AMO listing lacks and waits until AMO shows them (#217): AMO takes
 * none of them from the package. An icon already uploaded stays.
 */
async function amoLook(look, values, d) {
  const auth = () => ({ Authorization: d.creds.amoAuthorization(values) });
  const read = async () => {
    const res = await call(d.fetch, `${AMO_ADDON}/`, { headers: auth() });
    if (res.status !== 200) throw refused('Firefox Add-ons', 'listing not read', res);
    return amoLacks(res.body, look);
  };
  const patch = async (what, url, headers, body) => {
    const res = await call(d.fetch, url, { method: 'PATCH', headers: { ...auth(), ...headers }, body });
    if (res.status !== 200) throw refused('Firefox Add-ons', `${what} refused`, res);
  };
  const json = { 'Content-Type': 'application/json' };
  const lacks = await read();
  if (lacks.tags) await patch('tags', `${AMO_ADDON}/`, json, JSON.stringify({ tags: look.tags }));
  if (lacks.icon) {
    const form = new FormData();
    form.append('icon', new Blob([look.icon], { type: 'image/png' }), path.basename(AMO_ICON));
    await patch('icon', `${AMO_ADDON}/`, {}, form);
  }
  for (const { id, text } of lacks.captions) await patch(`caption of screenshot ${id}`, `${AMO_ADDON}/previews/${id}/`, json, JSON.stringify({ caption: { 'en-US': text } }));
  const set = [lacks.tags && 'tags', lacks.icon && 'icon', lacks.captions.length && 'captions'].filter(Boolean);
  if (!set.length) return 'Firefox Add-ons listing: tags, icon and captions unchanged';
  await poll(async () => {
    const left = await read();
    return !left.tags && !left.icon && !left.captions.length;
  }, d, 'Firefox Add-ons tags, icon and captions');
  return `Firefox Add-ons listing: ${set.join(', ')} set`;
}

/** `--listing`: needs no packed zip and records nothing in stores.json. */
async function releaseListing({ argv, root, creds, log, d }) {
  const listing = fs.readFileSync(path.join(root, LISTING_FILE), 'utf8');
  const lines = (name) => notesFor(listing, name, '').split('\n');
  const look = { tags: lines('amo-tags'), captions: lines('amo-captions'), icon: fs.readFileSync(path.join(root, AMO_ICON)) };
  const result = { plans: [`firefox listing: set the tags ${look.tags.join(', ')}, the icon and ${look.captions.length} captions where they are missing`], done: [], skipped: [], failed: [], missing: [] };
  if (argv.includes('--dry-run')) {
    log(`Dry run: nothing is sent.\n- ${result.plans[0]}`);
    return result;
  }
  const cred = creds.credentialById(STORES.firefox.cred);
  const values = creds.valuesOf(cred, creds.readTokens(creds.paths().tokens));
  if (!creds.isSetUp(cred, values)) {
    result.missing.push(cred.id);
    log(missingCreds(result.missing));
    return result;
  }
  try {
    result.done.push(await amoLook(look, values, d));
    log(`✅ ${result.done[0]}`);
  } catch (err) {
    result.failed.push(`firefox: ${err.message}`);
    log(`❌ ${err.message}`);
  }
  return result;
}

async function releaseEdge(inp, values, d) {
  const headers = d.creds.edgeHeaders(values);
  const base = `${EDGE_API}/v1/products/${inp.store.product}/submissions`;
  // the Location header holds the operation ID; an operation still in progress answers HTTP 202
  const finish = (res, url, what) => {
    if (res.status !== 202 || !res.location) throw refused('Edge Add-ons', `${what} refused`, res);
    return poll(async () => {
      const op = await call(d.fetch, `${url}/${res.location.split('/').pop()}`, { headers });
      if ((op.status !== 200 && op.status !== 202) || op.body.status === 'Failed') throw refused('Edge Add-ons', `${what} failed`, op);
      return op.body.status === 'Succeeded';
    }, d, `Edge Add-ons ${what}`);
  };
  const up = await call(d.fetch, `${base}/draft/package`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/zip' }, body: inp.bytes });
  await finish(up, `${base}/draft/package/operations`, 'package upload');
  const sub = await call(d.fetch, base, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ notes: inp.notes }) });
  await finish(sub, `${base}/operations`, 'submission');
  return `Edge Add-ons: ${inp.version} submitted for certification`;
}

async function releaseChrome(inp, values, d) {
  const auth = { Authorization: `Bearer ${await d.creds.cwsAccessToken(values, { fetch: d.fetch })}` };
  const item = `publishers/${values.cws_publisher_id}/items/${inp.store.item}`;
  const status = () => call(d.fetch, `${CWS_API}/v2/${item}:fetchStatus`, { headers: auth });
  const up = await call(d.fetch, `${CWS_API}/upload/v2/${item}:upload`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/zip' }, body: inp.bytes });
  if (up.status !== 200 || up.body.uploadState === 'FAILED') throw refused('Chrome Web Store', 'upload refused', up);
  if (up.body.uploadState !== 'SUCCEEDED') {
    await poll(async () => {
      const st = await status();
      if (st.status !== 200 || st.body.lastAsyncUploadState === 'FAILED') throw refused('Chrome Web Store', 'upload failed', st);
      return st.body.lastAsyncUploadState === 'SUCCEEDED';
    }, d, 'Chrome Web Store upload');
  }
  const pub = await call(d.fetch, `${CWS_API}/v2/${item}:publish`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}' });
  if (pub.status !== 200) throw refused('Chrome Web Store', 'publish refused', pub);
  // read back: a 200 from :publish once came with no state at all (Studio HQ L-0095)
  const st = await status();
  const revision = [st.body.submittedItemRevisionStatus, st.body.publishedItemRevisionStatus]
    .find((r) => r && (r.distributionChannels || []).some((c) => c.crxVersion === inp.version));
  if (!revision) throw refused('Chrome Web Store', `no revision ${inp.version} after publish`, st);
  return `Chrome Web Store: ${inp.version} ${revision.state}`;
}

const missingCreds = (ids) => `Missing store credentials: cd ~/StudioHQ && npm run creds:setup ${ids.join(' ')}`;

const RELEASE = { firefox: releaseFirefox, edge: releaseEdge, chrome: releaseChrome };

/** Returns { plans, done, skipped, failed, missing }; records each store that took the package in stores.json. */
export async function releaseStores({ argv = [], root = ROOT, creds, fetch: fetchImpl = fetch, log = console.log, sleep, pollMs = 3000, polls = 40, today = new Date().toISOString().slice(0, 10) } = {}) {
  const asked = argv.filter((a) => a.startsWith('--store=')).flatMap((a) => a.slice('--store='.length).split(','));
  for (const id of asked) if (!STORES[id]) throw new Error(`Unknown store "${id}": use ${Object.keys(STORES).join(', ')}.`);
  const ids = asked.length ? Object.keys(STORES).filter((id) => asked.includes(id)) : Object.keys(STORES);
  const d = { fetch: fetchImpl, creds, pollMs, polls, sleep: sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))) };
  if (argv.includes('--listing')) {
    if (ids.join() !== 'firefox') throw new Error('--listing is for Firefox Add-ons only: add --store=firefox.');
    return releaseListing({ argv, root, creds, log, d });
  }
  const { version, record, inputs } = releaseInputs(root, ids);
  const result = { plans: [], done: [], skipped: [], failed: [], missing: [] };
  const send = [];
  for (const id of ids) {
    const { hash, store } = inputs[id];
    const sent = store.sent;
    if (sent && sent.sha256 === hash && !argv.includes('--force')) {
      result.skipped.push(id);
      log(`- ${id}: unchanged since ${sent.version}, skipped`);
    } else if (sent && sent.version === version) {
      throw new Error(`${id} already has ${version} with other contents: bump the version first (node scripts/release.mjs bump).`);
    } else {
      send.push(id);
    }
  }
  const tokens = send.length ? creds.readTokens(creds.paths().tokens) : {};
  const values = {};
  for (const id of send) {
    const cred = creds.credentialById(STORES[id].cred);
    values[id] = creds.valuesOf(cred, tokens);
    if (!creds.isSetUp(cred, values[id])) result.missing.push(cred.id);
  }
  if (result.missing.length) {
    log(missingCreds(result.missing));
    return result;
  }
  for (const id of send) result.plans.push(`${id}: send ${path.basename(inputs[id].zip)} (${inputs[id].bytes.length} bytes) as ${version}${inputs[id].notes ? ` with ${inputs[id].notes.length} characters of reviewer notes` : ''}`);
  if (argv.includes('--dry-run')) {
    log(`Dry run for ${version}: nothing is sent.`);
    for (const plan of result.plans) log(`- ${plan}`);
    return result;
  }
  for (const id of send) {
    try {
      const line = await RELEASE[id](inputs[id], values[id], d);
      record[id].sent = { version, sha256: inputs[id].hash, date: today };
      fs.writeFileSync(path.join(root, STORES_FILE), JSON.stringify(record, null, 2) + '\n');
      result.done.push(line);
      log(`✅ ${line}`);
    } catch (err) {
      result.failed.push(`${id}: ${err.message}`);
      log(`❌ ${err.message}`);
    }
  }
  return result;
}

// the command line, with the real credentials: run by hand (npm run release:stores), never by the tests
/* node:coverage disable */
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const creds = await import(pathToFileURL(path.join(os.homedir(), 'StudioHQ', 'ops', 'credentials.mjs')).href);
  releaseStores({ argv: process.argv.slice(2), creds }).then(
    (r) => { if (r.failed.length || r.missing.length) process.exitCode = 1; },
    (err) => { console.error(`❌ ${err.message}`); process.exitCode = 1; },
  );
}
/* node:coverage enable */
