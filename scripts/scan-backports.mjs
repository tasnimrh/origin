#!/usr/bin/env node
// Looks for bug fixes on a project's main branch whose bug still ships on a
// maintained release branch, and checks each hit:
//   1. the branch contains the commit Origin blames,
//   2. no commit on the branch names the fix's issue key, and it has no cherry-pick of the fix (Origin's own checks),
//   3. the exact lines the fix removed are still present in the branch's copy of the file.
// Hits that pass all three still need a human look before anyone calls them a bug.
//
// Usage: node scripts/scan-backports.mjs <clone> <mainBranch> <KEY> <branch,branch,...> [days] [out.json]

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { analyze } from '../packages/runner/dist/index.js';

const [repo, main, project, branchList, daysArg, outPath] = process.argv.slice(2);
if (!repo || !main || !project || !branchList) {
  console.error('usage: node scripts/scan-backports.mjs <clone> <mainBranch> <KEY> <branches> [days] [out.json]');
  process.exit(2);
}
const branches = branchList.split(',');
const days = Number(daysArg ?? 120);

const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const tryGit = (...args) => {
  try {
    return git(...args);
  } catch {
    return null;
  }
};

const KEY = new RegExp(`${project}-\\d+`);
const BUG = /\b(fix|fixes|fixed|bug|npe|nullpointer|incorrect|wrong|leak|race|deadlock|broken|fails?|crash|corrupt\w*|lost|hang)\b/i;
const commits = git('log', '--no-merges', `--since=${days} days ago`, '--format=%H%x09%s', main)
  .trim()
  .split('\n')
  .filter(Boolean)
  .map((l) => l.split('\t'))
  .filter(([, s]) => KEY.test(s) && BUG.test(s));

console.error(`${commits.length} candidate fixes in the last ${days} days`);
const findings = [];
for (const [sha, subject] of commits) {
  let report;
  try {
    report = await analyze({ repo, fix: sha, projects: [project], branchPatterns: branches, skipReleaseInfo: false, tagPattern: '!*' });
  } catch (error) {
    console.error(`skip ${sha.slice(0, 10)}: ${String(error.message).split('\n')[0]}`);
    continue;
  }
  const top = report.candidates[0];
  if (!top || report.mode !== 'removed-lines' || report.missingFixBranches.length === 0) continue;
  // Check 3: the removed lines still exist, unchanged, in each branch's copy of the file.
  const stillThere = [];
  for (const branch of report.missingFixBranches) {
    const byPath = new Map();
    for (const e of top.evidence) {
      if (!byPath.has(e.path)) byPath.set(e.path, tryGit('show', `${branch}:${e.path}`));
    }
    const present = top.evidence.filter((e) => {
      const content = byPath.get(e.path);
      return content !== null && content.split('\n').some((line) => line.trim() === e.text.trim());
    });
    if (present.length === top.evidence.length) stillThere.push(branch);
  }
  if (stillThere.length === 0) continue;
  const finding = {
    fix: { commit: sha, subject, issueKey: report.fix.issueKey, date: report.fix.date },
    origin: { commit: top.commit, title: top.title, date: top.date, issueKeys: top.issueKeys, confidence: top.confidence, share: top.share },
    branches: stillThere,
    evidence: top.evidence.slice(0, 6),
  };
  findings.push(finding);
  console.error(`HIT ${report.fix.issueKey} ${sha.slice(0, 10)} <- ${top.issueKeys.join(',') || top.commit.slice(0, 10)} (${top.confidence}) missing on ${stillThere.join(', ')}`);
}
console.error(`${findings.length} hits`);
if (outPath) writeFileSync(outPath, JSON.stringify(findings, null, 2));
