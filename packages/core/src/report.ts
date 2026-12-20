/**
 * The report format the runner sends to the Jira app. Kept small and
 * versioned so the app can reject anything it does not understand.
 */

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
  };
  mode: 'removed-lines' | 'adjacent-lines' | 'none';
  candidates: ReportCandidate[];
  /** Release tags that contain the top candidate but not the fix, oldest first. */
  affectsVersions: string[];
  /** Maintained branches that contain the top candidate and lack the fix (or an equivalent patch). */
  missingFixBranches: string[];
  stats: {
    filesChanged: number;
    filesTraced: number;
    linesTraced: number;
    linesSkipped: number;
  };
}

const COMMIT = /^[0-9a-f]{7,64}$/;

/** Structural validation used by the Jira app before it stores anything. */
export function validateReport(value: unknown): { ok: true; report: OriginReport } | { ok: false; error: string } {
  if (typeof value !== 'object' || value === null) return { ok: false, error: 'not an object' };
  const r = value as Record<string, unknown>;
  if (r.schema !== REPORT_SCHEMA) return { ok: false, error: 'unknown schema' };
  const fix = r.fix as Record<string, unknown> | undefined;
  if (!fix || typeof fix.commit !== 'string' || !COMMIT.test(fix.commit)) return { ok: false, error: 'bad fix.commit' };
  if (fix.issueKey !== null && typeof fix.issueKey !== 'string') return { ok: false, error: 'bad fix.issueKey' };
  if (!Array.isArray(r.candidates)) return { ok: false, error: 'candidates must be an array' };
  for (const c of r.candidates as Record<string, unknown>[]) {
    if (typeof c.commit !== 'string' || !COMMIT.test(c.commit)) return { ok: false, error: 'bad candidate commit' };
    if (!Array.isArray(c.evidence)) return { ok: false, error: 'bad candidate evidence' };
  }
  if (!Array.isArray(r.affectsVersions) || !Array.isArray(r.missingFixBranches)) {
    return { ok: false, error: 'bad version or branch lists' };
  }
  return { ok: true, report: value as OriginReport };
}
