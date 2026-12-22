import {
  type BlameCommitInfo,
  type Implication,
  type OriginReport,
  REPORT_SCHEMA,
  confidenceLabel,
  extractIssueKeys,
  isMeaningfulLine,
  isTraceablePath,
  parseBlamePorcelain,
  parseUnifiedDiff,
  rankCandidates,
} from '@origin/core';
import {
  branchesContaining,
  cherryPickCheck,
  commitMeta,
  git,
  hasEquivalentFix,
  hasKeyedBackport,
  parents,
  revParse,
  tagsContaining,
} from './git.js';

export type Strategy = 'origin' | 'b-szz';

export interface AnalyzeOptions {
  repo: string;
  fix: string;
  /** Jira key of the bug; read from the fix commit message when omitted. */
  issueKey?: string;
  /** Limit issue-key detection to these Jira project keys. */
  projects?: string[];
  /** Ignore candidates authored after this time, e.g. when the bug was reported. */
  reportedAt?: Date;
  /** Branch name patterns (glob with *) that count as maintained release lines. */
  branchPatterns?: string[];
  /**
   * Which tags count as releases: comma-separated globs, with "!" to exclude,
   * e.g. "v*,release-*,!*-rc*". Default: every tag.
   */
  tagPattern?: string;
  /** 'origin' (default) or the plain 'b-szz' baseline used in evaluation. */
  strategy?: Strategy;
  maxCandidates?: number;
  repositoryName?: string;
  repositoryUrl?: string;
  /** URL template for commits, with {commit}; e.g. https://bitbucket.org/ws/repo/commits/{commit} */
  commitUrl?: string;
  /** Skip tag and branch lookups (used by the evaluation). */
  /** How many top candidates get their own releases and branches worked out (default 3). */
  exposureCandidates?: number;
  skipReleaseInfo?: boolean;
  /** Skip checking whether the fix applies cleanly to each branch missing it. */
  skipBackportCheck?: boolean;
}

export const DEFAULT_BRANCH_PATTERNS = [
  'release/*',
  'release-*',
  'releases/*',
  'rel/*',
  'maint/*',
  '*-maint',
  'stable/*',
  'support/*',
  'hotfix/*',
  '*.x',
];

export function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

/** Matches a branch whether written as local (`release/2.x`) or remote (`origin/release/2.x`). */
/** True when a tag matches a comma-separated glob list ("!" excludes). */
export function matchesTag(tag: string, spec: string | undefined): boolean {
  if (!spec) return true;
  const parts = spec.split(',').map((p) => p.trim()).filter(Boolean);
  const include = parts.filter((p) => !p.startsWith('!'));
  const exclude = parts.filter((p) => p.startsWith('!')).map((p) => p.slice(1));
  if (exclude.some((p) => globToRegExp(p).test(tag))) return false;
  return include.length === 0 || include.some((p) => globToRegExp(p).test(tag));
}

export function matchesBranch(branch: string, patterns: readonly string[]): boolean {
  const local = branch.includes('/') ? branch.slice(branch.indexOf('/') + 1) : branch;
  return patterns.some((p) => {
    const re = globToRegExp(p);
    return re.test(branch) || re.test(local);
  });
}

function blameArgs(strategy: Strategy): string[] {
  // B-SZZ is plain annotate. Origin ignores whitespace and follows code that
  // was moved or copied within and across files of the same commit.
  return strategy === 'b-szz' ? ['blame', '--porcelain', '--root'] : ['blame', '--porcelain', '--root', '-w', '-M', '-C'];
}

export async function analyze(options: AnalyzeOptions): Promise<OriginReport> {
  const strategy = options.strategy ?? 'origin';
  const repo = options.repo;
  const fix = await revParse(repo, options.fix);
  const fixParents = await parents(repo, fix);
  const parent = fixParents[0];
  const meta = await commitMeta(repo, fix);
  const fixIssue = options.issueKey ?? extractIssueKeys(`${meta.subject}\n${meta.body}`, options.projects)[0] ?? null;

  const base: Omit<OriginReport, 'candidates' | 'affectsVersions' | 'missingFixBranches' | 'backports' | 'mode' | 'stats'> = {
    schema: REPORT_SCHEMA,
    generatedAt: new Date().toISOString(),
    repository: { name: options.repositoryName ?? repo.split('/').filter(Boolean).pop() ?? 'repository', url: options.repositoryUrl },
    fix: {
      commit: fix,
      title: meta.subject,
      author: meta.author,
      date: new Date(meta.authorTime * 1000).toISOString(),
      issueKey: fixIssue,
      url: options.commitUrl?.replace('{commit}', fix),
      ...(fixParents.length > 1 ? { merge: true } : {}),
    },
  };

  if (!parent) {
    return { ...base, mode: 'none', candidates: [], affectsVersions: [], missingFixBranches: [], stats: { filesChanged: 0, filesTraced: 0, linesTraced: 0, linesSkipped: 0 } };
  }

  const diffArgs = ['diff', '--no-color', '--no-ext-diff', '-U0', '--find-renames'];
  if (strategy === 'origin') diffArgs.push('-w');
  const changes = parseUnifiedDiff(await git(repo, [...diffArgs, parent, fix]));

  const traceable = changes.filter(
    (c) => !c.binary && c.oldPath !== null && (strategy === 'b-szz' || isTraceablePath(c.oldPath)),
  );

  let linesSkipped = 0;
  const targets = new Map<string, { line: number; weight: number }[]>();
  for (const change of traceable) {
    const lines: { line: number; weight: number }[] = [];
    for (const removed of change.removed) {
      if (strategy === 'origin' && !isMeaningfulLine(removed.text)) {
        linesSkipped += 1;
        continue;
      }
      lines.push({ line: removed.line, weight: 1 });
    }
    if (lines.length > 0) targets.set(change.oldPath!, lines);
  }

  // A fix that only adds code (a missing check, a missing call) removes nothing
  // to blame. Origin then falls back to the lines right above each insertion.
  let mode: OriginReport['mode'] = 'removed-lines';
  if (targets.size === 0 && strategy === 'origin') {
    mode = 'adjacent-lines';
    for (const change of traceable) {
      const anchors = change.insertionAnchors.filter((a) => a > 0);
      if (anchors.length > 0) targets.set(change.oldPath!, anchors.map((line) => ({ line, weight: 0.5 })));
    }
  }
  if (targets.size === 0) mode = 'none';

  const implications: Implication[] = [];
  const commits = new Map<string, BlameCommitInfo>();
  for (const [path, lines] of targets) {
    const ranges = lines.flatMap(({ line }) => ['-L', `${line},${line}`]);
    const out = await git(repo, [...blameArgs(strategy), ...ranges, parent, '--', path], true);
    if (!out) continue;
    const blame = parseBlamePorcelain(out, path);
    for (const [commit, info] of blame.commits) if (!commits.has(commit)) commits.set(commit, info);
    const weightByLine = new Map(lines.map((l) => [l.line, l.weight]));
    for (const bl of blame.lines) {
      if (bl.boundary) continue;
      // In adjacent mode, skip anchors that are themselves blank or comments.
      if (mode === 'adjacent-lines' && !isMeaningfulLine(bl.text)) continue;
      implications.push({ commit: bl.commit, path, line: bl.finalLine, text: bl.text, weight: weightByLine.get(bl.finalLine) ?? 1 });
    }
  }

  const ranked = rankCandidates(implications, commits, {
    notAfter: options.reportedAt ? Math.floor(options.reportedAt.getTime() / 1000) : undefined,
  }).slice(0, options.maxCandidates ?? 5);

  const candidates: OriginReport['candidates'] = [];
  for (const c of ranked) {
    const cm = await commitMeta(repo, c.commit);
    candidates.push({
      commit: c.commit,
      title: cm.subject,
      author: c.author || cm.author,
      date: new Date((c.authorTime || cm.authorTime) * 1000).toISOString(),
      issueKeys: extractIssueKeys(`${cm.subject}\n${cm.body}`, options.projects).filter((k) => k !== fixIssue),
      confidence: confidenceLabel(c.share, mode === 'adjacent-lines'),
      share: Number(c.share.toFixed(3)),
      lineCount: c.lineCount,
      evidence: c.evidence.map((e) => ({ ...e, text: e.text.length > 200 ? `${e.text.slice(0, 197)}...` : e.text })),
      url: options.commitUrl?.replace('{commit}', c.commit),
    });
  }

  // Releases and branches depend on which commit introduced the bug, so they are worked out per
  // candidate (for the top few), and the panel shows the set for whichever candidate is selected.
  const branchRefs = new Map<string, string>();
  const exposureFor = async (bugCommit: string) => {
    const withBug = await tagsContaining(repo, bugCommit);
    const versions: string[] = [];
    for (const t of withBug) {
      if (withFix.has(t) || !matchesTag(t, options.tagPattern)) continue;
      // A release built from a branch that carries a backport of the fix is not affected.
      if (fixIssue && (await hasKeyedBackport(repo, t, bugCommit, fixIssue))) continue;
      if (await hasEquivalentFix(repo, t, fix, fixParents)) continue;
      versions.push(t);
    }
    const bugBranches = (await branchesContaining(repo, bugCommit)).filter((b) => matchesBranch(b, patterns));
    const seen = new Set<string>();
    const branches: string[] = [];
    // Remember the real ref behind each branch name, for the backport check below.
    for (const branch of bugBranches) {
      if (fixBranches.has(branch)) continue;
      const name = branch.includes('/') && branch.startsWith('origin/') ? branch.slice('origin/'.length) : branch;
      if (seen.has(name)) continue;
      if (await hasEquivalentFix(repo, branch, fix, fixParents)) continue;
      if (fixIssue && (await hasKeyedBackport(repo, branch, bugCommit, fixIssue))) continue;
      seen.add(name);
      branches.push(name);
      if (!branchRefs.has(name)) branchRefs.set(name, branch);
    }
    return { affectsVersions: versions, missingFixBranches: branches.sort() };
  };

  const patterns = options.branchPatterns ?? DEFAULT_BRANCH_PATTERNS;
  let withFix = new Set<string>();
  let fixBranches = new Set<string>();
  if (candidates.length > 0 && !options.skipReleaseInfo) {
    withFix = new Set(await tagsContaining(repo, fix));
    fixBranches = new Set(await branchesContaining(repo, fix));
    for (const c of candidates.slice(0, options.exposureCandidates ?? 3)) c.exposure = await exposureFor(c.commit);
  }
  // For every branch missing the fix (under any candidate), does the fix apply there as is?
  let backports: OriginReport['backports'];
  if (!options.skipBackportCheck && branchRefs.size > 0) {
    const checks: NonNullable<OriginReport['backports']> = [];
    for (const [name, ref] of [...branchRefs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const check = await cherryPickCheck(repo, ref, fix, fixParents);
      if (check) checks.push({ branch: name, ...check });
    }
    if (checks.length > 0) backports = checks;
  }
  const affectsVersions = candidates[0]?.exposure?.affectsVersions ?? [];
  const missingFixBranches = candidates[0]?.exposure?.missingFixBranches ?? [];

  return {
    ...base,
    mode,
    candidates,
    affectsVersions,
    missingFixBranches,
    ...(backports ? { backports } : {}),
    stats: {
      filesChanged: changes.length,
      filesTraced: targets.size,
      linesTraced: [...targets.values()].reduce((n, l) => n + l.length, 0),
      linesSkipped,
    },
  };
}
