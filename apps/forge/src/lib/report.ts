// Mirrors packages/core/src/report.ts. The Forge app is bundled on its own,
// so it keeps a copy; test/parity.test.ts fails if the two drift apart.

export const REPORT_SCHEMA = 'origin.report/1';

export interface ReportCandidate {
  commit: string;
  title: string;
  author: string;
  date: string;
  issueKeys: string[];
  confidence: 'high' | 'medium' | 'low';
  share: number;
  lineCount: number;
  evidence: { path: string; line: number; text: string }[];
  url?: string;
  /** Releases and branches computed for this candidate (the top few only). */
  exposure?: { affectsVersions: string[]; missingFixBranches: string[] };
}

/** Whether the original fix commit applies to a branch that still lacks it, by the same three-way merge `git cherry-pick` does. */
export interface BackportCheck {
  branch: string;
  applies: 'clean' | 'conflict';
  /** Files with a conflict, when it does not apply cleanly. */
  conflictedFiles: string[];
}

export interface OriginReport {
  schema: typeof REPORT_SCHEMA;
  generatedAt: string;
  repository: { name: string; url?: string };
  fix: {
    commit: string;
    title: string;
    author: string;
    date: string;
    issueKey: string | null;
    url?: string;
    /** True when the fix is a merge commit, so a backport needs `git cherry-pick -m 1`. */
    merge?: boolean;
  };
  mode: 'removed-lines' | 'adjacent-lines' | 'none';
  candidates: ReportCandidate[];
  /** Release tags that contain the top candidate but not the fix, oldest first. */
  affectsVersions: string[];
  /** Maintained branches that contain the top candidate and lack the fix (or an equivalent patch). */
  missingFixBranches: string[];
  /** One entry per branch missing the fix, for any candidate. Absent when the runner's git cannot check. */
  backports?: BackportCheck[];
  stats: {
    filesChanged: number;
    filesTraced: number;
    linesTraced: number;
    linesSkipped: number;
  };
}

const COMMIT = /^[0-9a-f]{7,64}$/;

type Result = { ok: true; report: OriginReport } | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === 'string';
const isOptionalString = (v: unknown) => v === undefined || typeof v === 'string';
const isCount = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isStringList = (v: unknown, max: number) => Array.isArray(v) && v.length <= max && v.every(isString);

function checkCandidate(c: unknown, i: number): string | null {
  const at = `candidates[${i}]`;
  if (!isObject(c)) return `${at} is not an object`;
  if (!isString(c.commit) || !COMMIT.test(c.commit)) return `bad ${at}.commit`;
  for (const f of ['title', 'author', 'date'] as const) if (!isString(c[f])) return `bad ${at}.${f}`;
  if (!isStringList(c.issueKeys, 50)) return `bad ${at}.issueKeys`;
  if (c.confidence !== 'high' && c.confidence !== 'medium' && c.confidence !== 'low') return `bad ${at}.confidence`;
  if (typeof c.share !== 'number' || !(c.share >= 0 && c.share <= 1)) return `bad ${at}.share`;
  if (!isCount(c.lineCount)) return `bad ${at}.lineCount`;
  if (!Array.isArray(c.evidence) || c.evidence.length > 500) return `bad ${at}.evidence`;
  for (const e of c.evidence) {
    if (!isObject(e) || !isString(e.path) || !isCount(e.line) || !isString(e.text)) return `bad ${at}.evidence entry`;
  }
  if (!isOptionalString(c.url)) return `bad ${at}.url`;
  if (c.exposure !== undefined) {
    if (!isObject(c.exposure) || !isStringList(c.exposure.affectsVersions, 2000) || !isStringList(c.exposure.missingFixBranches, 2000)) {
      return `bad ${at}.exposure`;
    }
  }
  return null;
}

/** Full structural validation used by the Jira app before it stores anything. */
export function validateReport(value: unknown): Result {
  if (!isObject(value)) return { ok: false, error: 'not an object' };
  const r = value;
  if (r.schema !== REPORT_SCHEMA) return { ok: false, error: 'unknown schema' };
  if (!isString(r.generatedAt)) return { ok: false, error: 'bad generatedAt' };
  if (!isObject(r.repository) || !isString(r.repository.name) || !isOptionalString(r.repository.url)) {
    return { ok: false, error: 'bad repository' };
  }
  const fix = r.fix;
  if (!isObject(fix) || !isString(fix.commit) || !COMMIT.test(fix.commit)) return { ok: false, error: 'bad fix.commit' };
  for (const f of ['title', 'author', 'date'] as const) if (!isString(fix[f])) return { ok: false, error: `bad fix.${f}` };
  if (fix.issueKey !== null && !isString(fix.issueKey)) return { ok: false, error: 'bad fix.issueKey' };
  if (!isOptionalString(fix.url)) return { ok: false, error: 'bad fix.url' };
  if (fix.merge !== undefined && typeof fix.merge !== 'boolean') return { ok: false, error: 'bad fix.merge' };
  if (r.mode !== 'removed-lines' && r.mode !== 'adjacent-lines' && r.mode !== 'none') return { ok: false, error: 'bad mode' };
  if (!Array.isArray(r.candidates) || r.candidates.length > 1000) return { ok: false, error: 'candidates must be an array' };
  for (let i = 0; i < r.candidates.length; i += 1) {
    const problem = checkCandidate(r.candidates[i], i);
    if (problem) return { ok: false, error: problem };
  }
  if (!isStringList(r.affectsVersions, 2000) || !isStringList(r.missingFixBranches, 2000)) {
    return { ok: false, error: 'bad version or branch lists' };
  }
  if (r.backports !== undefined) {
    if (!Array.isArray(r.backports) || r.backports.length > 100) return { ok: false, error: 'bad backports' };
    for (const b of r.backports) {
      if (!isObject(b) || !isString(b.branch) || (b.applies !== 'clean' && b.applies !== 'conflict') || !isStringList(b.conflictedFiles, 500)) {
        return { ok: false, error: 'bad backports entry' };
      }
    }
  }
  const st = r.stats;
  if (!isObject(st) || !isCount(st.filesChanged) || !isCount(st.filesTraced) || !isCount(st.linesTraced) || !isCount(st.linesSkipped)) {
    return { ok: false, error: 'bad stats' };
  }
  return { ok: true, report: value as unknown as OriginReport };
}

const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,9}-\d{1,7}$/;

export function isIssueKey(value: unknown): value is string {
  return typeof value === 'string' && ISSUE_KEY.test(value);
}

/** Keeps stored reports well under the storage value limit. */
export function trimReport(report: OriginReport): OriginReport {
  return {
    ...report,
    candidates: report.candidates.slice(0, 5).map((c) => ({
      ...c,
      title: c.title.slice(0, 300),
      issueKeys: c.issueKeys.slice(0, 5),
      evidence: c.evidence.slice(0, 12).map((e) => ({ ...e, path: e.path.slice(0, 300), text: e.text.slice(0, 200) })),
      exposure: c.exposure
        ? { affectsVersions: c.exposure.affectsVersions.slice(-50), missingFixBranches: c.exposure.missingFixBranches.slice(0, 30) }
        : undefined,
    })),
    affectsVersions: report.affectsVersions.slice(-50),
    missingFixBranches: report.missingFixBranches.slice(0, 30),
    backports: report.backports
      ? report.backports.slice(0, 30).map((b) => ({ branch: b.branch.slice(0, 200), applies: b.applies, conflictedFiles: b.conflictedFiles.slice(0, 20).map((f) => f.slice(0, 300)) }))
      : undefined,
  };
}
