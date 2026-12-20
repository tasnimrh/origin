/**
 * Parses `git blame --porcelain` output.
 */

export interface BlamedLine {
  commit: string;
  /** Line number in the blamed revision (the fix's parent). */
  finalLine: number;
  /** Line number in the commit that last touched the line. */
  originalLine: number;
  originalPath: string;
  boundary: boolean;
  text: string;
}

export interface BlameCommitInfo {
  author: string;
  authorMail: string;
  authorTime: number;
  summary: string;
}

export interface BlameResult {
  lines: BlamedLine[];
  commits: Map<string, BlameCommitInfo>;
}

const HEADER = /^([0-9a-f]{40}|[0-9a-f]{64}) (\d+) (\d+)(?: (\d+))?$/;

export function parseBlamePorcelain(output: string, defaultPath: string): BlameResult {
  const lines: BlamedLine[] = [];
  const commits = new Map<string, BlameCommitInfo>();
  const paths = new Map<string, string>();
  const boundaries = new Set<string>();

  let pending: { commit: string; original: number; final: number } | null = null;
  let info: Partial<BlameCommitInfo> = {};

  for (const raw of output.split('\n')) {
    if (pending === null) {
      const m = HEADER.exec(raw);
      if (m) {
        pending = { commit: m[1]!, original: Number(m[2]), final: Number(m[3]) };
        info = commits.has(pending.commit) ? {} : { author: '', authorMail: '', authorTime: 0, summary: '' };
      }
      continue;
    }
    if (raw.startsWith('\t')) {
      const c = pending.commit;
      if (!commits.has(c)) {
        commits.set(c, {
          author: info.author ?? '',
          authorMail: info.authorMail ?? '',
          authorTime: info.authorTime ?? 0,
          summary: info.summary ?? '',
        });
      }
      lines.push({
        commit: c,
        finalLine: pending.final,
        originalLine: pending.original,
        originalPath: paths.get(c) ?? defaultPath,
        boundary: boundaries.has(c),
        text: raw.slice(1),
      });
      pending = null;
      continue;
    }
    const space = raw.indexOf(' ');
    const key = space === -1 ? raw : raw.slice(0, space);
    const value = space === -1 ? '' : raw.slice(space + 1);
    switch (key) {
      case 'author':
        info.author = value;
        break;
      case 'author-mail':
        info.authorMail = value.replace(/^<|>$/g, '');
        break;
      case 'author-time':
        info.authorTime = Number(value);
        break;
      case 'summary':
        info.summary = value;
        break;
      case 'filename':
        paths.set(pending.commit, value);
        break;
      case 'boundary':
        boundaries.add(pending.commit);
        break;
      default:
        break;
    }
  }
  return { lines, commits };
}
