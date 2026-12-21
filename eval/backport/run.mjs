#!/usr/bin/env node
// Backport check, written and committed before its first run.
//
// Question: for each maintained branch that Origin reported as still missing a fix
// (and Apache's Jira agreed, verdict "agreeMissing" in eval/exposure/results.json),
// does the original fix commit apply to that branch without a conflict?
//
// Method, fixed in advance:
// - Cases: every row of eval/exposure/results.json with verdict "agreeMissing" (24 rows).
//   No row is added or removed.
// - The fix commit comes from eval/exposure/sample.json for that issue key.
// - The check is the same three-way merge `git cherry-pick` performs:
//   `git merge-tree --write-tree --merge-base=<fix>^1 <branch> <fix>`.
//   Exit code 0 means it applies cleanly, 1 means at least one conflict.
// - Nothing is written to any branch. Only the result tree is computed.
// - "Clean" means no textual conflict. It does not mean the backport compiles or its
//   tests pass; a person still reviews and tests it.
//
// Usage: node eval/backport/run.mjs <clonesDir>
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node eval/backport/run.mjs <clonesDir>');
const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const sample = read('../exposure/sample.json');
const exposure = read('../exposure/results.json');
const projects = Object.fromEntries(sample.projects.map((p) => [p.key, p]));
const fixOf = Object.fromEntries(sample.cases.map((c) => [c.issueKey, c]));
const git = (repo, args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

const rows = [];
for (const r of exposure.branchRows.filter((x) => x.verdict === 'agreeMissing')) {
  const c = fixOf[r.issueKey];
  const p = projects[c.project];
  const repo = join(dir, p.clone);
  const parent = git(repo, ['rev-parse', `${c.fix}^1`]);
  const branchTip = git(repo, ['rev-parse', `refs/heads/${r.branch}`]);
  const files = git(repo, ['diff', '--name-only', parent, c.fix]).split('\n').filter(Boolean);
  const res = spawnSync('git', ['-C', repo, 'merge-tree', '--write-tree', '--name-only', `--merge-base=${parent}`, branchTip, c.fix], { encoding: 'utf8' });
  if (res.status !== 0 && res.status !== 1) throw new Error(`merge-tree failed for ${r.issueKey} on ${r.branch}: ${res.stderr}`);
  const lines = res.stdout.split('\n');
  const conflicted = res.status === 1 ? lines.slice(1, lines.indexOf('')).filter(Boolean) : [];
  rows.push({ issueKey: r.issueKey, branch: r.branch, fix: c.fix, branchTip, filesChanged: files.length, clean: res.status === 0, conflictedFiles: conflicted });
  console.error(`${r.issueKey} -> ${r.branch}: ${res.status === 0 ? 'clean' : `conflict in ${conflicted.length} file(s)`}`);
}

const clean = rows.filter((x) => x.clean).length;
const results = {
  schema: 'origin.backport-results/1',
  cases: rows.length,
  clean,
  conflict: rows.length - clean,
  cleanShare: Math.round((clean / rows.length) * 1000) / 10,
  rows,
};
writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify(results, null, 2) + '\n');
console.log(`${clean} of ${rows.length} apply cleanly (${results.cleanShare}%)`);
