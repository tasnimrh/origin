#!/usr/bin/env node
// Runs Origin on the frozen sample and records, per fix: the releases it reports,
// and for each maintained branch whether the branch carries the suspected cause,
// already contains the original fix commit, and whether Origin flags it as
// still missing the fix. Jira records are added later by score.mjs.
// Usage: node eval/exposure/run.mjs <clonesDir>
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyze } from '../../packages/runner/dist/index.js';

const dir = process.argv[2];
const sample = JSON.parse(readFileSync(new URL('./sample.json', import.meta.url), 'utf8'));
const projects = Object.fromEntries(sample.projects.map((p) => [p.key, p]));
const isAncestor = (repo, a, b) => {
  try {
    execFileSync('git', ['-C', repo, 'merge-base', '--is-ancestor', a, b]);
    return true;
  } catch {
    return false;
  }
};

const out = [];
for (const c of sample.cases) {
  const p = projects[c.project];
  const repo = join(dir, p.clone);
  let report;
  try {
    report = await analyze({ repo, fix: c.fix, projects: [p.key], branchPatterns: p.branches, tagPattern: p.tags, exposureCandidates: 1 });
  } catch (error) {
    out.push({ ...c, error: String(error.message).split('\n')[0] });
    console.error(`error ${c.issueKey}`);
    continue;
  }
  const top = report.candidates[0];
  const branches = p.branches.map((b) => ({
    branch: b,
    containsCause: top ? isAncestor(repo, top.commit, b) : false,
    containsFixCommit: isAncestor(repo, c.fix, b),
    originSaysMissing: report.missingFixBranches.includes(b),
  }));
  out.push({
    ...c,
    mode: report.mode,
    cause: top ? { commit: top.commit, title: top.title, confidence: top.confidence } : null,
    affectsTags: report.affectsVersions,
    branches,
  });
  console.error(`${c.issueKey}: ${top ? top.commit.slice(0, 8) : 'no candidate'}; ${report.affectsVersions.length} tags; missing ${report.missingFixBranches.join(',') || '-'}`);
}
writeFileSync(new URL('./origin-output.json', import.meta.url), JSON.stringify(out, null, 2));
