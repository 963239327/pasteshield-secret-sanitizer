#!/usr/bin/env node
// Which PasteShield version each store serves (public APIs, no credentials).
//
//   node scripts/store-versions.mjs                 print the live versions
//   node scripts/store-versions.mjs 1.2.3 --wait    poll until every store serves 1.2.3 (fails after ~20 min);
//                                                   writes a table to $GITHUB_STEP_SUMMARY when set
//   node scripts/store-versions.mjs 1.2.3 --has open-vsx|mcp-registry   exit 0 when that store already has it
import fs from 'node:fs';

const EXT_ID = 'craftleaf-studio.pasteshield-ai-secret-sanitizer';
const MCP_NAME = 'io.github.963239327/pasteshield-secret-sanitizer';

async function json(url, init) {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

export const STORES = {
  'vscode-marketplace': async () => {
    const body = { filters: [{ criteria: [{ filterType: 7, value: EXT_ID }] }], flags: 1 };
    const data = await json('https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json;api-version=3.0-preview.1' },
      body: JSON.stringify(body)
    });
    return [data.results[0].extensions[0].versions[0].version];
  },
  'open-vsx': async () => [(await json(`https://open-vsx.org/api/${EXT_ID.replace('.', '/')}`)).version],
  'mcp-registry': async () => {
    const data = await json(`https://registry.modelcontextprotocol.io/v0/servers?search=${encodeURIComponent(MCP_NAME)}`);
    return data.servers.filter((s) => s.server.name === MCP_NAME).map((s) => s.server.version);
  }
};

async function live(name) {
  try {
    return await STORES[name]();
  } catch (err) {
    return [`error: ${err.message}`];
  }
}

async function main() {
  const [version, flag, store] = process.argv.slice(2);
  if (flag === '--has') return (await live(store)).includes(version) ? 0 : 1;
  const tries = flag === '--wait' ? 40 : 1;
  let rows = [];
  for (let i = 0; i < tries; i++) {
    rows = await Promise.all(Object.keys(STORES).map(async (name) => ({ name, versions: await live(name) })));
    if (!version || rows.every((r) => r.versions.includes(version))) break;
    if (i < tries - 1) await new Promise((r) => setTimeout(r, 30000));
  }
  const ok = (r) => !version || r.versions.includes(version);
  const table = ['| Store | Live | OK |', '| --- | --- | --- |', ...rows.map((r) => `| ${r.name} | ${r.versions.join(', ')} | ${ok(r) ? '✅' : '❌'} |`)].join('\n');
  console.log(table);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Store versions${version ? ` (expected ${version})` : ''}\n\n${table}\n`);
  return rows.every(ok) ? 0 : 1;
}

process.exitCode = await main();
