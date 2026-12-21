#!/usr/bin/env node
// Freezes the sample for the release-and-branch check before any analysis runs.
// For each project: bug-fix commits on the main branch between FROM and TO whose
// subject names a Jira key, ordered by a salted hash, first N kept.
// Usage: node eval/exposure/select.mjs <clonesDir>
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FROM = '2025-11-01';
const TO = '2026-05-31';
const PER_PROJECT = 25;
const SALT = 'origin-exposure-2026-12-21';
const BUG = /\b(fix|fixes|fixed|bug|npe|nullpointer|incorrect|wrong|leak|race|deadlock|broken|fails?|crash|corrupt\w*|lost|hang)\b/i;

export const PROJECTS = [
  { key: 'ZOOKEEPER', clone: 'zookeeper.git', main: 'master', branches: ['branch-3.8', 'branch-3.9'], tags: 'release-3.*,!*-rc*,!release-3.9.7-*' },
  { key: 'KAFKA', clone: 'kafka.git', main: 'trunk', branches: ['4.0', '4.1', '4.2', '4.3'], tags: '[0-9]*.[0-9]*.[0-9]*,!*-rc*,!*candidate*' },
  { key: 'HBASE', clone: 'hbase.git', main: 'master', branches: ['branch-2.5', 'branch-2.6', 'branch-3'], tags: 'rel/2.*,rel/3.*' },
];

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node eval/exposure/select.mjs <clonesDir>');
  process.exit(2);
}
const cases = [];
for (const p of PROJECTS) {
  const repo = join(dir, p.clone);
  const key = new RegExp(`\\b${p.key}-\\d+`);
  const lines = execFileSync('git', ['-C', repo, 'log', '--no-merges', '--first-parent', `--since=${FROM}`, `--until=${TO}`, '--format=%H%x09%s', p.main], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'))
    .filter(([, s]) => key.test(s) && BUG.test(s));
  const seen = new Set();
  const picked = lines
    .map(([sha, subject]) => ({ sha, subject, issueKey: subject.match(key)[0], h: createHash('sha256').update(SALT + sha).digest('hex') }))
    .sort((a, b) => a.h.localeCompare(b.h))
    .filter((c) => (seen.has(c.issueKey) ? false : (seen.add(c.issueKey), true)))
    .slice(0, PER_PROJECT);
  for (const c of picked) cases.push({ project: p.key, fix: c.sha, issueKey: c.issueKey, subject: c.subject });
  console.error(`${p.key}: ${lines.length} candidate fixes, ${picked.length} kept`);
}
const body = JSON.stringify({ from: FROM, to: TO, perProject: PER_PROJECT, salt: SALT, projects: PROJECTS, cases }, null, 2);
writeFileSync(new URL('./sample.json', import.meta.url), body);
const hash = createHash('sha256').update(body).digest('hex');
writeFileSync(new URL('./SAMPLE.sha256', import.meta.url), `${hash}  sample.json\n`);
console.error(`frozen ${cases.length} cases, sha256 ${hash}`);
