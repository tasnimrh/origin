#!/usr/bin/env node
// Runs the frozen evaluation slice (eval/cases.json) against three systems:
//   origin  : this project's tracer (whitespace-insensitive blame with move/copy detection,
//             test/doc/comment filters, adjacent-line fallback for add-only fixes)
//   b-szz   : plain SZZ (annotate every removed line, no filters)
//   naive   : the most recent earlier commit that touched any file the fix changed
// Writes eval/results.json. Cases whose repository cannot be cloned in time,
// or whose commits no longer exist, are counted as unavailable, never dropped silently.
//
// Usage: node eval/run.mjs [--cache <dir>] [--concurrency 3] [--clone-timeout 240]

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { analyze } from '../packages/runner/dist/index.js';

const exec = promisify(execFile);
const { values } = parseArgs({
  options: {
    cache: { type: 'string', default: join(process.env.HOME ?? '/tmp', '.cache', 'origin-eval') },
    concurrency: { type: 'string', default: '3' },
    'clone-timeout': { type: 'string', default: '240' },
  },
});

const root = new URL('..', import.meta.url).pathname;
const manifest = JSON.parse(readFileSync(join(root, 'eval/MANIFEST.json'), 'utf8'));
for (const [file, hash] of Object.entries(manifest.files)) {
  const actual = createHash('sha256').update(readFileSync(join(root, file), 'utf8')).digest('hex');
  if (actual !== hash) throw new Error(`${file} changed after freezing (expected ${hash}, got ${actual})`);
}
const cases = JSON.parse(readFileSync(join(root, 'eval/cases.json'), 'utf8'));
mkdirSync(values.cache, { recursive: true });

async function git(dir, args, timeoutMs = 120000) {
  const { stdout } = await exec('git', ['-C', dir, ...args], { maxBuffer: 256 * 1024 * 1024, timeout: timeoutMs });
  return stdout;
}

const cloning = new Map();
async function ensureRepo(name) {
  const dir = join(values.cache, name.replace('/', '__'));
  if (existsSync(join(dir, 'HEAD'))) return dir;
  if (!cloning.has(name)) {
    cloning.set(
      name,
      exec('git', ['clone', '--bare', '--quiet', `https://github.com/${name}.git`, dir], {
        timeout: Number(values['clone-timeout']) * 1000,
        maxBuffer: 64 * 1024 * 1024,
      }).then(() => dir),
    );
  }
  return cloning.get(name);
}

async function naive(dir, fix) {
  const [parentLine] = (await git(dir, ['rev-list', '--parents', '-n', '1', fix])).trim().split('\n');
  const parent = parentLine.split(' ')[1];
  if (!parent) return [];
  const files = (await git(dir, ['diff', '--name-only', parent, fix])).split('\n').filter(Boolean);
  if (files.length === 0) return [];
  const last = (await git(dir, ['log', '-1', '--format=%H', parent, '--', ...files])).trim();
  return last ? [last] : [];
}

/** First line of an error, without local paths, so results files are the same on every machine. */
function reasonOf(error) {
  return String(error.message ?? error).split('\n')[0].split(values.cache).join('<cache>').slice(0, 200);
}

async function evaluateCase(c) {
  const out = { id: c.id, repo: c.repo, truth: c.bugs };
  let dir;
  try {
    dir = await ensureRepo(c.repo);
    await git(dir, ['cat-file', '-e', `${c.fix}^{commit}`]);
  } catch (error) {
    return { ...out, status: 'unavailable', reason: reasonOf(error) };
  }
  try {
    const origin = await analyze({ repo: dir, fix: c.fix, skipReleaseInfo: true, maxCandidates: 1000 });
    const bszz = await analyze({ repo: dir, fix: c.fix, skipReleaseInfo: true, maxCandidates: 1000, strategy: 'b-szz' });
    return {
      ...out,
      status: 'ok',
      systems: {
        origin: { ranked: origin.candidates.map((x) => x.commit), mode: origin.mode },
        'b-szz': { ranked: bszz.candidates.map((x) => x.commit), mode: bszz.mode },
        naive: { ranked: await naive(dir, c.fix), mode: 'last-touch' },
      },
    };
  } catch (error) {
    return { ...out, status: 'error', reason: reasonOf(error) };
  }
}

function score(rows, system) {
  let tp = 0;
  let reported = 0;
  let truthTotal = 0;
  let top1 = 0;
  let top3 = 0;
  let empty = 0;
  for (const r of rows) {
    const truth = new Set(r.truth);
    const ranked = r.systems[system].ranked;
    truthTotal += truth.size;
    reported += ranked.length;
    tp += ranked.filter((x) => truth.has(x)).length;
    if (ranked.length === 0) empty += 1;
    if (ranked[0] && truth.has(ranked[0])) top1 += 1;
    if (ranked.slice(0, 3).some((x) => truth.has(x))) top3 += 1;
  }
  const precision = reported ? tp / reported : 0;
  const recall = truthTotal ? tp / truthTotal : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  const round = (x) => Number(x.toFixed(3));
  return {
    cases: rows.length,
    top1Accuracy: round(top1 / rows.length),
    top3Accuracy: round(top3 / rows.length),
    setPrecision: round(precision),
    setRecall: round(recall),
    setF1: round(f1),
    noAnswer: empty,
  };
}

const concurrency = Number(values.concurrency);
const results = new Array(cases.length);
let next = 0;
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (next < cases.length) {
      const i = next++;
      const c = cases[i];
      const started = Date.now();
      results[i] = await evaluateCase(c);
      process.stderr.write(`[${i + 1}/${cases.length}] ${c.repo} ${results[i].status} ${((Date.now() - started) / 1000).toFixed(0)}s\n`);
    }
  }),
);

const ok = results.filter((r) => r.status === 'ok');
const summary = {
  schema: 'origin.eval-results/1',
  generatedAt: new Date().toISOString(),
  manifest: manifest.files,
  definitions: {
    top1Accuracy: 'share of evaluated fixes whose first-ranked candidate is a developer-confirmed bug-inducing commit',
    top3Accuracy: 'share of evaluated fixes with a developer-confirmed bug-inducing commit among the first three candidates',
    setPrecision: 'confirmed bug-inducing commits among all candidates returned, micro-averaged',
    setRecall: 'confirmed bug-inducing commits found, out of all confirmed ones, micro-averaged',
  },
  totals: {
    selected: cases.length,
    evaluated: ok.length,
    unavailable: results.filter((r) => r.status === 'unavailable').length,
    errors: results.filter((r) => r.status === 'error').length,
  },
  systems: {
    origin: score(ok, 'origin'),
    'b-szz': score(ok, 'b-szz'),
    naive: score(ok, 'naive'),
  },
  cases: results,
};
writeFileSync(join(root, 'eval/results.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({ totals: summary.totals, systems: summary.systems }, null, 2));
