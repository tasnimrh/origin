// Pure decisions the app makes, kept free of Forge calls so they can be tested.

export interface LinkType {
  id: string;
  name: string;
  inward: string;
  outward: string;
}

/** Prefers a "causes / is caused by" link type; falls back to "relates to". */
export function chooseLinkType(types: LinkType[]): { type: LinkType; causal: boolean } | null {
  const causal = types.find((t) => /caus/i.test(t.outward) && /caused/i.test(t.inward));
  if (causal) return { type: causal, causal: true };
  const relates = types.find((t) => /relat/i.test(t.name) || /relat/i.test(t.outward));
  if (relates) return { type: relates, causal: false };
  return null;
}

export interface IssueLinkView {
  id: string;
  type: { name: string };
  inwardIssue?: { key: string };
  outwardIssue?: { key: string };
}

/**
 * Looks at the bug's links after creating one. From the bug's point of view
 * the correct link shows the origin issue under `inwardIssue` (read as
 * "bug <inward> origin", i.e. "is caused by"). If the origin shows up under
 * `outwardIssue` instead, the link reads "bug causes origin" and must be flipped.
 */
export function linkDirection(links: IssueLinkView[], typeName: string, originKey: string): 'correct' | 'reversed' | 'missing' {
  const ofType = links.filter((l) => l.type.name === typeName);
  if (ofType.some((l) => l.inwardIssue?.key === originKey)) return 'correct';
  if (ofType.some((l) => l.outwardIssue?.key === originKey)) return 'reversed';
  return 'missing';
}

export function findReversedLinkId(links: IssueLinkView[], typeName: string, originKey: string): string | null {
  return links.find((l) => l.type.name === typeName && l.outwardIssue?.key === originKey)?.id ?? null;
}

/** Normalises tag and version names: "v2.3.0", "rel/commons-lang-2.3.0", "LANG_2_3_0" and "2.3.0" all compare equal. */
export function normaliseVersion(name: string): string {
  const lower = name.trim().toLowerCase().replace(/(\d)_(?=\d)/g, '$1.');
  const numeric = /(\d+(?:\.\d+)+(?:[-.]?[a-z]+\d*)?)$/.exec(lower);
  return numeric ? numeric[1]! : lower;
}

export function matchVersions(tags: string[], projectVersions: { id: string; name: string }[]) {
  const byNorm = new Map(projectVersions.map((v) => [normaliseVersion(v.name), v]));
  const matched: { tag: string; version: { id: string; name: string } }[] = [];
  const unmatched: string[] = [];
  for (const tag of tags) {
    const v = byNorm.get(normaliseVersion(tag));
    if (v) matched.push({ tag, version: v });
    else unmatched.push(tag);
  }
  return { matched, unmatched };
}

/** Which candidate the panel should lead with, given the user's earlier verdicts. */
export function currentCandidateIndex(candidateCommits: string[], rejected: string[]): number {
  const index = candidateCommits.findIndex((c) => !rejected.includes(c));
  return index;
}

/** Name for a Jira version created from a tag: the version number when there is one. */
export function versionNameForTag(tag: string): string {
  const n = normaliseVersion(tag);
  return /^\d/.test(n) ? n : tag;
}

/**
 * Releases and branches for one candidate. The runner computes them for the top few candidates;
 * older reports only carry them for the first candidate, at the top level.
 */
export function exposureOf(
  report: { candidates: { commit: string; exposure?: { affectsVersions: string[]; missingFixBranches: string[] } }[]; affectsVersions: string[]; missingFixBranches: string[] },
  commit: string,
): { affectsVersions: string[]; missingFixBranches: string[] } | null {
  const candidate = report.candidates.find((c) => c.commit === commit);
  if (!candidate) return null;
  if (candidate.exposure) return candidate.exposure;
  if (report.candidates[0]?.commit === commit) return { affectsVersions: report.affectsVersions, missingFixBranches: report.missingFixBranches };
  return null;
}

export function shortSha(commit: string): string {
  return commit.slice(0, 8);
}

/** Atlassian Document Format paragraph(s) for comments and descriptions. */
export function adf(paragraphs: (string | { text: string; href?: string; code?: boolean }[])[]) {
  return {
    type: 'doc',
    version: 1,
    content: paragraphs.map((p) => ({
      type: 'paragraph',
      content: (typeof p === 'string' ? [{ text: p }] : p)
        .filter((n) => n.text.length > 0)
        .map((n) => {
          const node: { type: 'text'; text: string; marks?: { type: string; attrs?: { href: string } }[] } = { type: 'text', text: n.text };
          const marks: { type: string; attrs?: { href: string } }[] = [];
          if ('href' in n && n.href) marks.push({ type: 'link', attrs: { href: n.href } });
          if ('code' in n && n.code) marks.push({ type: 'code' });
          if (marks.length) node.marks = marks;
          return node;
        }),
    })),
  };
}

// ---------------------------------------------------------------------------
// Backports: one plan per branch still missing the fix. Shared by the panel
// preview, the task Origin creates, and the read-only MCP tool, so all three
// say the same thing.
// ---------------------------------------------------------------------------

export interface BackportView {
  branch: string;
  applies: 'clean' | 'conflict' | 'unknown';
  conflictedFiles: string[];
}

export function backportFor(
  report: { backports?: { branch: string; applies: 'clean' | 'conflict'; conflictedFiles: string[] }[] },
  branch: string,
): BackportView {
  const check = report.backports?.find((b) => b.branch === branch);
  return check ? { branch, applies: check.applies, conflictedFiles: check.conflictedFiles } : { branch, applies: 'unknown', conflictedFiles: [] };
}

export function backportSummary(bugKey: string, branch: string): string {
  return `Backport ${bugKey} fix to ${branch}`;
}

/** Commands for a person or a coding agent to try the backport on a local branch. Nothing is pushed. A merge-commit fix is picked against its first parent. */
export function backportCommands(bugKey: string, fixCommit: string, branch: string, merge = false): string[] {
  const local = `backport/${bugKey}-${branch}`.replace(/[^A-Za-z0-9._/-]/g, '-');
  return ['git fetch origin', `git switch -c ${local} ${shellWord(`origin/${branch}`)}`, `git cherry-pick -x ${merge ? '-m 1 ' : ''}${shellWord(fixCommit)}`];
}

/** Git allows characters such as ; $ and | in branch names, so anything unusual is quoted before an agent runs it. */
function shellWord(value: string): string {
  return /^[A-Za-z0-9._/@+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

export function backportStatusText(view: BackportView): string {
  if (view.applies === 'clean') {
    return `The fix applies to ${view.branch} without a conflict (checked with the same three-way merge git cherry-pick does). Build and run the tests before merging.`;
  }
  if (view.applies === 'conflict') {
    const n = view.conflictedFiles.length;
    return `The fix conflicts on ${view.branch} in ${n} file${n === 1 ? '' : 's'}: ${view.conflictedFiles.join(', ')}. A person needs to adapt it.`;
  }
  return `Origin could not check whether the fix applies to ${view.branch} as is. Try it on a local branch.`;
}

export function backportDescription(args: {
  bugKey: string;
  view: BackportView;
  repository: string;
  fix: { commit: string; title: string; url?: string; merge?: boolean };
}) {
  const { bugKey, view, repository, fix } = args;
  return adf([
    `Origin found that ${view.branch} still contains the suspected cause of ${bugKey} and not its fix.`,
    [{ text: 'Fix: ' }, { text: shortSha(fix.commit), href: fix.url, code: true }, { text: ` "${fix.title}" in ${repository}.` }],
    backportStatusText(view),
    'To try it on a local branch:',
    ...backportCommands(bugKey, fix.commit, view.branch, fix.merge === true).map((c) => [{ text: c, code: true }]),
    `Created by Origin from ${bugKey}. A person reviews, tests and merges the backport.`,
  ]);
}

/** Task, then Story, then any standard type that is not a bug. */
export function chooseTaskType<T extends { name: string; subtask: boolean }>(types: T[]): T | null {
  const standard = types.filter((t) => !t.subtask);
  return (
    standard.find((t) => /^task$/i.test(t.name)) ??
    standard.find((t) => /^story$/i.test(t.name)) ??
    standard.find((t) => !/^bug$/i.test(t.name)) ??
    standard[0] ??
    null
  );
}

/** "Relates to" for the backport task. */
export function chooseRelatesType(types: LinkType[]): LinkType | null {
  return types.find((t) => /^relates$/i.test(t.name)) ?? types.find((t) => /relat/i.test(t.name) || /relat/i.test(t.outward)) ?? null;
}
