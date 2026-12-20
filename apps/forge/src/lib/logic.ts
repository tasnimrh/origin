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
