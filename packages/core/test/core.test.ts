import { describe, expect, it } from 'vitest';
import {
  extractIssueKeys,
  isMeaningfulLine,
  isTraceablePath,
  parseBlamePorcelain,
  parseUnifiedDiff,
  rankCandidates,
  sign,
  validateReport,
  verify,
  REPORT_SCHEMA,
} from '../src/index.js';

describe('parseUnifiedDiff', () => {
  it('collects removed lines with old-side numbers and insertion anchors', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 1..2 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -3,2 +3 @@ function x() {',
      '-  if (a > b) {',
      '-    return a;',
      '+  if (a >= b) {',
      '@@ -10,0 +10,2 @@',
      '+  check();',
      '+  check2();',
      '@@ -20 +21 @@',
      '-old',
      '+new',
      'diff --git a/img.png b/img.png',
      'Binary files a/img.png and b/img.png differ',
      'diff --git a/new.ts b/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new.ts',
      '@@ -0,0 +1 @@',
      '+x',
    ].join('\n');
    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(3);
    expect(files[0]).toMatchObject({ oldPath: 'src/a.ts', newPath: 'src/a.ts', insertionAnchors: [10] });
    expect(files[0]!.removed).toEqual([
      { line: 3, text: '  if (a > b) {' },
      { line: 4, text: '    return a;' },
      { line: 20, text: 'old' },
    ]);
    expect(files[1]!.binary).toBe(true);
    expect(files[2]).toMatchObject({ oldPath: null, newPath: 'new.ts', insertionAnchors: [0] });
  });

  it('handles renamed paths', () => {
    const diff = ['diff --git a/old/x.py b/new/x.py', '--- a/old/x.py', '+++ b/new/x.py', '@@ -1 +1 @@', '-a = 1', '+a = 2'].join('\n');
    expect(parseUnifiedDiff(diff)[0]).toMatchObject({ oldPath: 'old/x.py', newPath: 'new/x.py' });
  });
});

describe('filters', () => {
  it.each([
    ['src/main/java/Foo.java', true],
    ['src/test/java/FooTest.java', false],
    ['lib/__tests__/x.js', false],
    ['pkg/x_test.go', false],
    ['tests/test_x.py', false],
    ['README.md', false],
    ['CHANGELOG', false],
    ['package-lock.json', false],
    ['app/widget.spec.ts', false],
    ['src/contest/Scorer.java', true],
  ])('isTraceablePath(%s) = %s', (path, expected) => {
    expect(isTraceablePath(path)).toBe(expected);
  });

  it.each([
    ['  return a + b;', true],
    ['', false],
    ['   ', false],
    ['  }', false],
    ['  });', false],
    ['// comment', false],
    [' * javadoc line', false],
    ['/* block */', false],
    ['# python comment', false],
    ['#include <stdio.h>', true],
    ['*ptr = value;', true],
    ['x = y  # trailing comment', true],
  ])('isMeaningfulLine(%j) = %s', (text, expected) => {
    expect(isMeaningfulLine(text)).toBe(expected);
  });
});

describe('parseBlamePorcelain', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const out = [
    `${a} 5 3 1`,
    'author Ada',
    'author-mail <ada@example.com>',
    'author-time 1700000000',
    'summary PROJ-1 add comparator',
    'filename src/old.ts',
    '\tif (x > y) {',
    `${b} 9 4 1`,
    'author Bob',
    'author-mail <bob@example.com>',
    'author-time 1600000000',
    'summary initial',
    'boundary',
    'filename src/a.ts',
    '\treturn x;',
    `${a} 6 5`,
    '\t  return y;',
  ].join('\n');

  it('maps lines to commits, paths and metadata', () => {
    const r = parseBlamePorcelain(out, 'src/a.ts');
    expect(r.lines).toHaveLength(3);
    expect(r.lines[0]).toMatchObject({ commit: a, finalLine: 3, originalLine: 5, originalPath: 'src/old.ts', boundary: false });
    expect(r.lines[1]).toMatchObject({ commit: b, boundary: true });
    expect(r.lines[2]).toMatchObject({ commit: a, finalLine: 5, text: '  return y;' });
    expect(r.commits.get(a)).toEqual({ author: 'Ada', authorMail: 'ada@example.com', authorTime: 1700000000, summary: 'PROJ-1 add comparator' });
  });
});

describe('rankCandidates', () => {
  const commits = new Map([
    ['c1', { author: 'A', authorMail: '', authorTime: 100, summary: 'one' }],
    ['c2', { author: 'B', authorMail: '', authorTime: 200, summary: 'two' }],
    ['c3', { author: 'C', authorMail: '', authorTime: 300, summary: 'three' }],
  ]);
  const imps = [
    { commit: 'c1', path: 'a', line: 1, text: 'x', weight: 1 },
    { commit: 'c1', path: 'a', line: 2, text: 'y', weight: 1 },
    { commit: 'c2', path: 'b', line: 1, text: 'z', weight: 1 },
    { commit: 'c3', path: 'b', line: 2, text: 'w', weight: 1 },
  ];

  it('ranks by implicated weight, then recency', () => {
    const r = rankCandidates(imps, commits);
    expect(r.map((c) => c.commit)).toEqual(['c1', 'c3', 'c2']);
    expect(r[0]!.share).toBeCloseTo(0.5);
  });

  it('is independent of input order', () => {
    const shuffled = [imps[3]!, imps[1]!, imps[2]!, imps[0]!];
    expect(rankCandidates(shuffled, commits)).toEqual(rankCandidates(imps, commits));
  });

  it('drops candidates after the report date', () => {
    expect(rankCandidates(imps, commits, { notAfter: 250 }).map((c) => c.commit)).toEqual(['c1', 'c2']);
  });
});

describe('extractIssueKeys', () => {
  it('finds keys and ignores standards and CVEs', () => {
    expect(extractIssueKeys('LANG-1234: fix NPE (see CVE-2021-44228, UTF-8, SHA-256) relates PROJ-7 and LANG-1234')).toEqual([
      'LANG-1234',
      'PROJ-7',
    ]);
  });
  it('restricts to given projects', () => {
    expect(extractIssueKeys('ABC-1 DEF-2', ['def'])).toEqual(['DEF-2']);
  });
});

describe('signature', () => {
  it('accepts a fresh signature and rejects tampering, staleness and missing headers', () => {
    const body = '{"a":1}';
    const ts = '1700000000000';
    const sig = sign('s3cret', ts, body);
    expect(verify({ secret: 's3cret', timestamp: ts, signature: sig, body, nowMs: 1700000001000 })).toEqual({ ok: true });
    expect(verify({ secret: 's3cret', timestamp: ts, signature: sig, body: '{"a":2}', nowMs: 1700000001000 })).toEqual({ ok: false, reason: 'mismatch' });
    expect(verify({ secret: 'other', timestamp: ts, signature: sig, body, nowMs: 1700000001000 })).toEqual({ ok: false, reason: 'mismatch' });
    expect(verify({ secret: 's3cret', timestamp: ts, signature: sig, body, nowMs: 1700000000000 + 10 * 60 * 1000 })).toEqual({ ok: false, reason: 'stale' });
    expect(verify({ secret: 's3cret', timestamp: undefined, signature: sig, body, nowMs: 0 })).toEqual({ ok: false, reason: 'missing-header' });
  });
});

describe('validateReport', () => {
  const candidate = {
    commit: '1234567',
    title: 'PROJ-0 add pricing',
    author: 'Dev',
    date: '2024-01-01T00:00:00Z',
    issueKeys: ['PROJ-0'],
    confidence: 'high',
    share: 1,
    lineCount: 2,
    evidence: [{ path: 'a.js', line: 3, text: 'x > 1' }],
    exposure: { affectsVersions: ['v1'], missingFixBranches: [] },
  };
  const good = {
    schema: REPORT_SCHEMA,
    generatedAt: '2026-12-20T00:00:00Z',
    repository: { name: 'repo' },
    fix: { commit: 'abcdef1', title: 'fix', author: 'Dev', date: '2026-01-01T00:00:00Z', issueKey: 'PROJ-1' },
    mode: 'removed-lines',
    candidates: [candidate],
    affectsVersions: [],
    missingFixBranches: [],
    stats: { filesChanged: 1, filesTraced: 1, linesTraced: 2, linesSkipped: 0 },
  };
  it('accepts a well-formed report', () => {
    expect(validateReport(good)).toMatchObject({ ok: true });
  });
  it('rejects bad shapes', () => {
    expect(validateReport({ ...good, schema: 'x' }).ok).toBe(false);
    expect(validateReport({ ...good, fix: { ...good.fix, commit: 'not a sha' } }).ok).toBe(false);
    expect(validateReport({ ...good, candidates: [{ ...candidate, commit: 'zz' }] }).ok).toBe(false);
    expect(validateReport(null).ok).toBe(false);
  });
  it('rejects a correctly shaped report with incomplete candidates (regression)', () => {
    const noTitle: Record<string, unknown> = { ...candidate };
    delete noTitle.title;
    expect(validateReport({ ...good, candidates: [noTitle] })).toEqual({ ok: false, error: 'bad candidates[0].title' });
    expect(validateReport({ ...good, candidates: [{ commit: '1234567', evidence: [] }] }).ok).toBe(false);
    expect(validateReport({ ...good, candidates: [{ ...candidate, evidence: [{ path: 'a', line: 1 }] }] }).ok).toBe(false);
    expect(validateReport({ ...good, candidates: [{ ...candidate, confidence: 'certain' }] }).ok).toBe(false);
    expect(validateReport({ ...good, candidates: [{ ...candidate, share: 2 }] }).ok).toBe(false);
    expect(validateReport({ ...good, candidates: [{ ...candidate, exposure: { affectsVersions: 'v1' } }] }).ok).toBe(false);
    expect(validateReport({ ...good, stats: undefined }).ok).toBe(false);
    expect(validateReport({ ...good, mode: 'other' }).ok).toBe(false);
    expect(validateReport({ ...good, repository: {} }).ok).toBe(false);
  });
  it('accepts reports with or without backport checks, and rejects malformed ones', () => {
    const clean = { branch: 'release/1.x', applies: 'clean', conflictedFiles: [] };
    const conflict = { branch: 'release/2.x', applies: 'conflict', conflictedFiles: ['src/a.js'] };
    expect(validateReport({ ...good, backports: [clean, conflict] }).ok).toBe(true);
    expect(validateReport({ ...good, backports: 'clean' })).toEqual({ ok: false, error: 'bad backports' });
    expect(validateReport({ ...good, backports: [{ ...clean, applies: 'maybe' }] })).toEqual({ ok: false, error: 'bad backports entry' });
    expect(validateReport({ ...good, backports: [{ ...conflict, conflictedFiles: [1] }] }).ok).toBe(false);
    expect(validateReport({ ...good, backports: [{ applies: 'clean', conflictedFiles: [] }] }).ok).toBe(false);
  });
});
