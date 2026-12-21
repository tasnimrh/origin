#!/usr/bin/env node
// Scores Origin's releases and branches against what Apache Jira records.
// Inputs: sample.json (frozen), origin-output.json (run.mjs), jira-records.txt
// (key;affects versions;fix versions;resolution, from the public Apache Jira on 2026-12-21).
// Usage: node eval/exposure/score.mjs <clonesDir>
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const here = (f) => new URL(`./${f}`, import.meta.url);
const sample = JSON.parse(readFileSync(here('sample.json'), 'utf8'));
const output = JSON.parse(readFileSync(here('origin-output.json'), 'utf8'));
const jira = Object.fromEntries(
  readFileSync(here('jira-records.txt'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => l.split(';'))
    .map(([key, a, f, r]) => [key, { affects: a ? a.split('|') : [], fix: f ? f.split('|') : [], resolution: r || null }]),
);
const projects = Object.fromEntries(sample.projects.map((p) => [p.key, p]));
const tagFor = { ZOOKEEPER: (v) => `release-${v}`, KAFKA: (v) => v, HBASE: (v) => `rel/${v}` };
const lineOf = (branch) => `${branch.replace(/^branch-/, '')}.`;
const tagExists = (repo, tag) => {
  try {
    execFileSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]);
    return true;
  } catch {
    return false;
  }
};

const b = { agreeMissing: 0, agreeBackported: 0, flaggedButJiraRecordsFix: 0, notFlaggedButJiraRecordsNone: 0 };
const branchRows = [];
const r = { fixesWithRecordedAffects: 0, recordedMappable: 0, recordedFound: 0 };
const releaseRows = [];
let noCandidate = 0;
let noRecord = 0;
let emptyAffects = 0;
for (const o of output) {
  const rec = jira[o.issueKey];
  if (rec.affects.length === 0) emptyAffects++;
  if (o.error || !o.cause) {
    noCandidate++;
    continue;
  }
  const repo = join(dir, projects[o.project].clone);
  if (rec.resolution !== 'Fixed' || rec.fix.length === 0) {
    noRecord++;
  } else {
    for (const br of o.branches) {
      if (!br.containsCause || br.containsFixCommit) continue;
      const jiraFixed = rec.fix.some((v) => v.startsWith(lineOf(br.branch)));
      const verdict = br.originSaysMissing
        ? jiraFixed
          ? 'flaggedButJiraRecordsFix'
          : 'agreeMissing'
        : jiraFixed
          ? 'agreeBackported'
          : 'notFlaggedButJiraRecordsNone';
      b[verdict]++;
      branchRows.push({ issueKey: o.issueKey, branch: br.branch, originSaysMissing: br.originSaysMissing, jiraFixVersions: rec.fix, verdict });
    }
  }
  const mappable = rec.affects.map((v) => tagFor[o.project](v)).filter((t) => tagExists(repo, t));
  if (mappable.length > 0) {
    r.fixesWithRecordedAffects++;
    r.recordedMappable += mappable.length;
    const found = mappable.filter((t) => o.affectsTags.includes(t));
    r.recordedFound += found.length;
    releaseRows.push({ issueKey: o.issueKey, recorded: mappable, foundByOrigin: found, originReleases: o.affectsTags.length });
  }
}
const pairs = Object.values(b).reduce((x, y) => x + y, 0);
const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : null);
const result = {
  schema: 'origin.exposure-results/1',
  sampleSha256: readFileSync(here('SAMPLE.sha256'), 'utf8').split(' ')[0],
  fixes: output.length,
  noCandidate,
  noJiraFixRecord: noRecord,
  fixesWithEmptyAffectsVersions: emptyAffects,
  branches: { pairs, ...b, agreement: pct(b.agreeMissing + b.agreeBackported, pairs) },
  releases: { ...r, coverage: pct(r.recordedFound, r.recordedMappable) },
  branchRows,
  releaseRows,
};
writeFileSync(here('results.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ...result, branchRows: undefined, releaseRows: undefined }, null, 2));
