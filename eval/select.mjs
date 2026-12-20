#!/usr/bin/env node
// Picks the frozen evaluation slice from the developer-informed SZZ oracle.
// Rule (decided before any run): order cases by sha256("origin-eval-2026:" + id),
// skip repositories on the size deny-list below, keep the first SAMPLE_SIZE.
// Writes eval/cases.json and eval/MANIFEST.json. Commit both before running eval/run.mjs.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const SAMPLE_SIZE = 60;
const SALT = 'origin-eval-2026:';
// Repositories too large to clone with full history in a reasonable time.
const TOO_LARGE = new Set([
  'torvalds/linux',
  'odoo/odoo',
  'qemu/qemu',
  'chromium/chromium',
  'mozilla/gecko-dev',
  'llvm/llvm-project',
  'gcc-mirror/gcc',
  'microsoft/vscode',
  'tensorflow/tensorflow',
  'kubernetes/kubernetes',
  'apple/swift',
  'rust-lang/rust',
  'freebsd/freebsd-src',
  'freebsd/freebsd',
  'openbsd/src',
  'NetBSD/src',
  'php/php-src',
  'python/cpython',
  'nodejs/node',
  'dotnet/runtime',
  'godotengine/godot',
  'JetBrains/intellij-community',
  'elastic/elasticsearch',
  'apache/spark',
  'WebKit/WebKit',
  'brave/brave-core',
  'mirror/busybox',
]);

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

const oraclePath = new URL('./data/bugfix_commits_all.json', import.meta.url);
const oracleText = readFileSync(oraclePath, 'utf8');
const oracle = JSON.parse(oracleText);

const ordered = oracle
  .map((c) => ({ c, key: sha256(SALT + c.id) }))
  .sort((a, b) => a.key.localeCompare(b.key))
  .map((x) => x.c)
  .filter((c) => !TOO_LARGE.has(c.repo_name));

const cases = ordered.slice(0, SAMPLE_SIZE).map((c) => ({
  id: c.id,
  repo: c.repo_name,
  fix: c.fix_commit_hash,
  bugs: c.bug_commit_hash,
  language: c.language,
}));

const casesText = `${JSON.stringify(cases, null, 2)}\n`;
writeFileSync(new URL('./cases.json', import.meta.url), casesText);
writeFileSync(
  new URL('./MANIFEST.json', import.meta.url),
  `${JSON.stringify(
    {
      schema: 'origin.eval-manifest/1',
      frozenAt: new Date().toISOString(),
      rule: `sha256("${SALT}" + id) ascending, excluding ${TOO_LARGE.size} very large repositories, first ${SAMPLE_SIZE}`,
      source: 'Rosa et al., "Evaluating SZZ Implementations Through a Developer-informed Oracle", ICSE 2021; json-input-raw/bugfix_commits_all.json',
      files: {
        'eval/data/bugfix_commits_all.json': sha256(oracleText),
        'eval/cases.json': sha256(casesText),
      },
    },
    null,
    2,
  )}\n`,
);
console.log(`selected ${cases.length} cases from ${oracle.length}`);
