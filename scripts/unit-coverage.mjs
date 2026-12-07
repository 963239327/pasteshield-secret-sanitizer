#!/usr/bin/env node
// Unit-test coverage gate (Studio HQ D-018). Zero dependencies: Node's own test runner and coverage (Node >= 22).
// Unlike `node --test --experimental-test-coverage` on its own, source files that no test loads count as 0 %,
// so the number can't look better by testing less.
//
//   node scripts/unit-coverage.mjs             report, worst files first
//   node scripts/unit-coverage.mjs --check     fail when tests fail or coverage is below the floor (npm run check, CI)
//   node scripts/unit-coverage.mjs --ratchet   raise the floor to today's numbers; it never goes down
//   node scripts/unit-coverage.mjs --json      summary for the Studio HQ daily report
//   --root <dir> --config <file>               measure another checkout, or use another config file
//
// coverage.config.json (next to package.json):
//   {
//     "tests":   ["tests/**/*.test.ts"],
//     "include": ["src/**/*.ts"],
//     "exclude": [{ "glob": "src/render/**", "why": "canvas drawing; runs only in a browser, covered by the boot smoke" }],
//     "nodeArgs": [],
//     "floor":   { "lines": 0, "branches": 0, "functions": 0 }
//   }
// Every exclusion needs a reason. The target is 100 for all three numbers.
// Canonical copy: ~/StudioHQ/templates/unit-coverage/unit-coverage.mjs. Copy it into a repo's scripts/; don't fork it.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const TARGET = 100;
const KEYS = ['lines', 'branches', 'functions'];

/** Per-file counters from an lcov report, keyed by path relative to `root`. */
export function parseLcov(text, root) {
  const files = new Map();
  let cur = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('SF:')) {
      cur = { lf: 0, lh: 0, brf: 0, brh: 0, fnf: 0, fnh: 0 };
      const p = line.slice(3);
      files.set(path.relative(root, path.isAbsolute(p) ? p : path.join(root, p)), cur); // Node writes paths relative to cwd
    } else if (line === 'end_of_record') {
      cur = null;
    } else if (cur) {
      const i = line.indexOf(':');
      const key = { LF: 'lf', LH: 'lh', BRF: 'brf', BRH: 'brh', FNF: 'fnf', FNH: 'fnh' }[line.slice(0, i)];
      if (key) cur[key] = Number(line.slice(i + 1)) || 0;
    }
  }
  return files;
}

/** Rough counters for a file no test loaded: code lines, functions and branch points, none of them hit. */
export function estimateUnloaded(text) {
  let inBlock = false;
  let lf = 0;
  const code = [];
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (inBlock) {
      if (l.includes('*/')) inBlock = false;
      continue;
    }
    if (!l || l.startsWith('//')) continue;
    if (l.startsWith('/*')) {
      if (!l.includes('*/')) inBlock = true;
      continue;
    }
    lf++;
    code.push(l);
  }
  const body = code.join('\n');
  const fnf = (body.match(/\bfunction\b|=>|^\s*(?:async\s+)?[A-Za-z_$][\w$]*\s*\([^)]*\)\s*{/gm) ?? []).length;
  const brf = (body.match(/\bif\s*\(|\?\?|\|\||&&|\bcase\b|[^?.]\?[^?.:]/g) ?? []).length * 2;
  return { lf, lh: 0, brf, brh: 0, fnf, fnh: 0, unloaded: true };
}

const pct = (hit, found) => (found ? (hit / found) * 100 : 100);
const round1 = (n) => Math.floor(n * 10) / 10;

/** Totals and per-file rows for the files in scope. */
export function summarize(perFile) {
  const t = { lf: 0, lh: 0, brf: 0, brh: 0, fnf: 0, fnh: 0 };
  const rows = [];
  for (const [file, c] of perFile) {
    for (const k of Object.keys(t)) t[k] += c[k];
    rows.push({ file, lines: pct(c.lh, c.lf), branches: pct(c.brh, c.brf), functions: pct(c.fnh, c.fnf), unloaded: !!c.unloaded });
  }
  rows.sort((a, b) => a.lines - b.lines || a.branches - b.branches || a.file.localeCompare(b.file));
  return {
    lines: pct(t.lh, t.lf),
    branches: pct(t.brh, t.brf),
    functions: pct(t.fnh, t.fnf),
    rows,
    unloaded: rows.filter((r) => r.unloaded).map((r) => r.file),
  };
}

/** Why a --check run fails, or an empty list. */
export function gateFailures(summary, floor = {}, testsPassed = true) {
  const out = [];
  if (!testsPassed) out.push('unit tests failed');
  for (const k of KEYS) if (round1(summary[k]) < (floor[k] ?? 0)) out.push(`${k} ${round1(summary[k])} % < floor ${floor[k]} %`);
  if (KEYS.every((k) => (floor[k] ?? 0) >= TARGET) && summary.unloaded.length) out.push(`${summary.unloaded.length} file(s) no test loads`);
  return out;
}

/** The floor after a ratchet: today's numbers (rounded down), never lower than before. */
export function ratchet(floor = {}, summary) {
  return Object.fromEntries(KEYS.map((k) => [k, Math.min(TARGET, Math.max(floor[k] ?? 0, round1(summary[k])))]));
}

/** Arguments for the `node --test` run that measures coverage (Node < 23 needs a flag for TypeScript tests). */
export function testRunArgs(cfg, testFiles, excludes, lcovFile, nodeMajor = Number(process.versions.node.split('.')[0])) {
  const nodeArgs = cfg.nodeArgs ?? [];
  // One process for all test files by default: Node merges per-process coverage lossily and can report uncovered
  // branches as covered (L-0061). "isolation": "process" opts out, for suites that can't share a process.
  const isolation = cfg.isolation === 'process' || nodeArgs.some((a) => a.startsWith('--experimental-test-isolation')) ? [] : ['--experimental-test-isolation=none'];
  return [
    ...nodeArgs,
    ...isolation,
    ...(testFiles.some((f) => /\.[cm]?tsx?$/.test(f)) && nodeMajor < 23 ? ['--experimental-strip-types'] : []),
    '--test',
    '--experimental-test-coverage',
    ...(cfg.include ?? []).map((g) => `--test-coverage-include=${g}`),
    ...[...excludes.map((e) => e.glob), ...(cfg.tests ?? [])].map((g) => `--test-coverage-exclude=${g}`),
    '--test-reporter=lcov', `--test-reporter-destination=${lcovFile}`,
    '--test-reporter=spec', '--test-reporter-destination=stdout',
    ...testFiles,
  ];
}

/** The CLI. The options are for tests: the working directory, the test-run spawner, output and exit. */
export function main(args = process.argv.slice(2), { cwd = process.cwd(), spawn = spawnSync, log = console.log, exit = process.exit, nodeMajor } = {}) {
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const JSON_OUT = args.includes('--json');
  const root = fs.realpathSync(path.resolve(opt('--root') ?? cwd));
  const configFile = path.resolve(root, opt('--config') ?? 'coverage.config.json');
  const cfg = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const excludes = (cfg.exclude ?? []).map((e) => (typeof e === 'string' ? { glob: e, why: '' } : e));
  const expand = (patterns) => [...new Set((patterns ?? []).flatMap((p) => fs.globSync(p, { cwd: root })))].sort();
  const testFiles = expand(cfg.tests);
  const sources = expand(cfg.include).filter((f) => !testFiles.includes(f) && !excludes.some((e) => path.matchesGlob(f, e.glob)));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-coverage-'));
  const lcovFile = path.join(tmp, 'lcov.info');
  const nodeArgs = testRunArgs(cfg, testFiles, excludes, lcovFile, nodeMajor);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // when run from inside another test runner, the inner one would skip its reporters
  const run = testFiles.length
    ? spawn(process.execPath, nodeArgs, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', JSON_OUT ? 'pipe' : 'inherit', JSON_OUT ? 'pipe' : 'inherit'], timeout: (cfg.timeoutSec ?? 600) * 1000, maxBuffer: 256 * 1024 * 1024 })
    : { status: 0 };
  const testsPassed = run.status === 0;
  const lcov = fs.existsSync(lcovFile) ? parseLcov(fs.readFileSync(lcovFile, 'utf8'), root) : new Map();
  fs.rmSync(tmp, { recursive: true, force: true });

  const perFile = new Map(sources.map((f) => [f, lcov.get(f) ?? estimateUnloaded(fs.readFileSync(path.join(root, f), 'utf8'))]));
  const s = summarize(perFile);
  const floor = cfg.floor ?? {};
  const fails = gateFailures(s, floor, testsPassed);

  if (args.includes('--ratchet') && testsPassed) {
    cfg.floor = ratchet(floor, s);
    fs.writeFileSync(configFile, `${JSON.stringify(cfg, null, 2)}\n`);
  }
  if (JSON_OUT) {
    log(JSON.stringify({
      root, testsPassed, target: TARGET, floor: cfg.floor ?? floor, tests: testFiles.length, files: sources.length,
      lines: round1(s.lines), branches: round1(s.branches), functions: round1(s.functions),
      unloaded: s.unloaded, excluded: excludes, worst: s.rows.slice(0, 15).map((r) => ({ ...r, lines: round1(r.lines), branches: round1(r.branches), functions: round1(r.functions) })),
    }));
  } else {
    const f = (n) => `${round1(n).toFixed(1).padStart(5)} %`;
    log(`\n=== Unit-test coverage: ${path.basename(root)} (target ${TARGET} %, Studio HQ D-018) ===`);
    log(`lines ${f(s.lines)} · branches ${f(s.branches)} · functions ${f(s.functions)}   floor: ${KEYS.map((k) => `${k} ${floor[k] ?? 0}`).join(', ')}`);
    log(`${sources.length} file(s) in scope, ${testFiles.length} test file(s)${testsPassed ? '' : ', TESTS FAILED'}`);
    if (s.unloaded.length) log(`No test loads ${s.unloaded.length} file(s) (counted as 0 %, estimated size): ${s.unloaded.join(', ')}`);
    const short = s.rows.filter((r) => r.lines < TARGET || r.branches < TARGET || r.functions < TARGET);
    if (short.length) {
      log('Below 100 % (lines / branches / functions):');
      for (const r of short.slice(0, 25)) log(`  ${f(r.lines)} ${f(r.branches)} ${f(r.functions)}  ${r.file}${r.unloaded ? '  (not loaded)' : ''}`);
      if (short.length > 25) log(`  … and ${short.length - 25} more`);
    }
    if (excludes.length) log(`Excluded: ${excludes.map((e) => `${e.glob}${e.why ? ` (${e.why})` : ''}`).join('; ')}`);
    if (args.includes('--ratchet') && testsPassed) log(`Floor now ${KEYS.map((k) => `${k} ${cfg.floor[k]}`).join(', ')}`);
    if (args.includes('--check')) log(fails.length ? `\n❌ coverage gate: ${fails.join('; ')}` : '\n✅ coverage gate passed');
  }
  return exit(args.includes('--check') && fails.length ? 1 : testsPassed || args.includes('--json') ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
