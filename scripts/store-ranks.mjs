#!/usr/bin/env node
// Prints PasteShield's search rank (top 50, relevance) on the VS Code Marketplace and Open VSX (#11).
// Usage: node scripts/store-ranks.mjs ["query" ...]
const ID = 'craftleaf-studio.pasteshield-ai-secret-sanitizer';
const QUERIES = ['secret', 'secrets', 'api key', 'env secrets', 'mask secrets', 'leak', 'secret scanner', 'copilot secrets',
  'prompt secrets', 'redact', 'sanitize', '.env', 'dotenv', 'api keys', 'dlp', 'pii', 'data loss prevention'];

async function marketplace(q) {
  const res = await fetch('https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json;api-version=3.0-preview.1' },
    body: JSON.stringify({ filters: [{ criteria: [{ filterType: 8, value: 'Microsoft.VisualStudio.Code' }, { filterType: 10, value: q }], pageNumber: 1, pageSize: 50, sortBy: 0, sortOrder: 0 }], flags: 0 })
  });
  if (!res.ok) throw new Error(`Marketplace ${res.status} for "${q}"`);
  return (await res.json()).results[0].extensions.map((e) => `${e.publisher.publisherName}.${e.extensionName}`);
}

async function openVsx(q) {
  const res = await fetch(`https://open-vsx.org/api/-/search?size=50&query=${encodeURIComponent(q)}`);
  if (!res.ok) throw new Error(`Open VSX ${res.status} for "${q}"`);
  return (await res.json()).extensions.map((e) => `${e.namespace}.${e.name}`);
}

const rank = (ids) => { const i = ids.indexOf(ID); return i < 0 ? '—' : String(i + 1); };
const queries = process.argv.length > 2 ? process.argv.slice(2) : QUERIES;
console.log(`Ranks read ${new Date().toISOString()} (top 50, relevance; — = not in the top 50)\n`);
console.log('| Query | VS Code Marketplace | Open VSX |\n| --- | :-: | :-: |');
for (const q of queries) console.log(`| ${q} | ${rank(await marketplace(q))} | ${rank(await openVsx(q))} |`);
