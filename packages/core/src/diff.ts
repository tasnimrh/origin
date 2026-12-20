/**
 * Parses `git diff -U0` output into the old-side lines a fix removed or
 * changed, plus anchors for hunks that only added lines.
 */

export interface RemovedLine {
  /** 1-based line number in the parent (pre-fix) version of the file. */
  line: number;
  text: string;
}

export interface FileChange {
  oldPath: string | null;
  newPath: string | null;
  removed: RemovedLine[];
  /** Old-side line numbers directly above a pure insertion (0 = top of file). */
  insertionAnchors: number[];
  binary: boolean;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function stripPrefix(path: string, prefix: 'a/' | 'b/'): string | null {
  if (path === '/dev/null') return null;
  const unquoted = path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1) : path;
  return unquoted.startsWith(prefix) ? unquoted.slice(prefix.length) : unquoted;
}

export function parseUnifiedDiff(diff: string): FileChange[] {
  const files: FileChange[] = [];
  let current: FileChange | null = null;
  let oldCursor = 0;

  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      current = { oldPath: null, newPath: null, removed: [], insertionAnchors: [], binary: false };
      files.push(current);
      continue;
    }
    if (!current) continue;

    if (raw.startsWith('--- ')) {
      current.oldPath = stripPrefix(raw.slice(4).trim(), 'a/');
      continue;
    }
    if (raw.startsWith('+++ ')) {
      current.newPath = stripPrefix(raw.slice(4).trim(), 'b/');
      continue;
    }
    if (raw.startsWith('Binary files ')) {
      current.binary = true;
      continue;
    }
    const hunk = HUNK.exec(raw);
    if (hunk) {
      const oldStart = Number(hunk[1]);
      const oldCount = hunk[2] === undefined ? 1 : Number(hunk[2]);
      if (oldCount === 0) {
        // Pure insertion after old line `oldStart` (0 means before line 1).
        current.insertionAnchors.push(oldStart);
      }
      oldCursor = oldStart;
      continue;
    }
    if (raw.startsWith('-') && !raw.startsWith('---')) {
      current.removed.push({ line: oldCursor, text: raw.slice(1) });
      oldCursor += 1;
    }
  }
  return files;
}
