/**
 * Turns blamed lines into a ranked list of candidate introducing commits.
 */

import type { BlameCommitInfo } from './blame.js';

export interface Implication {
  commit: string;
  path: string;
  /** Line number in the fix's parent. */
  line: number;
  text: string;
  /** 1 for a line the fix removed or changed, 0.5 for a line next to a pure insertion. */
  weight: number;
}

export interface RankedCandidate {
  commit: string;
  score: number;
  /** Share of the total implicated weight, 0..1. */
  share: number;
  lineCount: number;
  author: string;
  authorTime: number;
  summary: string;
  evidence: { path: string; line: number; text: string }[];
}

export interface RankOptions {
  /** Drop candidates authored after this time (unix seconds), e.g. when the bug was reported. */
  notAfter?: number;
  maxEvidencePerCandidate?: number;
}

export function rankCandidates(
  implications: readonly Implication[],
  commits: ReadonlyMap<string, BlameCommitInfo>,
  options: RankOptions = {},
): RankedCandidate[] {
  const maxEvidence = options.maxEvidencePerCandidate ?? 12;
  const byCommit = new Map<string, Implication[]>();
  for (const imp of implications) {
    const info = commits.get(imp.commit);
    if (options.notAfter !== undefined && info && info.authorTime > options.notAfter) continue;
    const list = byCommit.get(imp.commit) ?? [];
    list.push(imp);
    byCommit.set(imp.commit, list);
  }

  let total = 0;
  for (const list of byCommit.values()) for (const imp of list) total += imp.weight;

  const ranked: RankedCandidate[] = [];
  for (const [commit, list] of byCommit) {
    const info = commits.get(commit);
    const score = list.reduce((sum, imp) => sum + imp.weight, 0);
    const sorted = [...list].sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path) || a.line - b.line);
    ranked.push({
      commit,
      score,
      share: total > 0 ? score / total : 0,
      lineCount: list.length,
      author: info?.author ?? '',
      authorTime: info?.authorTime ?? 0,
      summary: info?.summary ?? '',
      evidence: sorted.slice(0, maxEvidence).map(({ path, line, text }) => ({ path, line, text })),
    });
  }

  // Most implicated weight first; among equals the most recent change, then a
  // stable hash order so the result never depends on input order.
  ranked.sort((a, b) => b.score - a.score || b.authorTime - a.authorTime || a.commit.localeCompare(b.commit));
  return ranked;
}

export function confidenceLabel(share: number, fallbackMode: boolean): 'high' | 'medium' | 'low' {
  if (fallbackMode) return 'low';
  if (share >= 0.6) return 'high';
  if (share >= 0.3) return 'medium';
  return 'low';
}
