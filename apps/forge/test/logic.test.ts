import { describe, expect, it } from 'vitest';
import {
  adf,
  chooseLinkType,
  currentCandidateIndex,
  findReversedLinkId,
  linkDirection,
  matchVersions,
  normaliseVersion,
  versionNameForTag,
  exposureOf,
} from '../src/lib/logic';
import { isIssueKey, trimReport, type OriginReport } from '../src/lib/report';

const defaultTypes = [
  { id: '1', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
  { id: '2', name: 'Cloners', inward: 'is cloned by', outward: 'clones' },
  { id: '3', name: 'Relates', inward: 'relates to', outward: 'relates to' },
  { id: '4', name: 'Problem/Incident', inward: 'is caused by', outward: 'causes' },
];

describe('link type choice', () => {
  it('prefers causes / is caused by', () => {
    expect(chooseLinkType(defaultTypes)).toEqual({ type: defaultTypes[3], causal: true });
  });
  it('falls back to relates', () => {
    expect(chooseLinkType(defaultTypes.slice(0, 3))).toEqual({ type: defaultTypes[2], causal: false });
  });
  it('returns null when neither exists', () => {
    expect(chooseLinkType(defaultTypes.slice(0, 2))).toBeNull();
  });
});

describe('link direction check', () => {
  const type = { name: 'Problem/Incident' };
  it('origin under inwardIssue reads "bug is caused by origin"', () => {
    expect(linkDirection([{ id: '9', type, inwardIssue: { key: 'P-1' } }], 'Problem/Incident', 'P-1')).toBe('correct');
  });
  it('detects and locates a reversed link', () => {
    const links = [{ id: '9', type, outwardIssue: { key: 'P-1' } }];
    expect(linkDirection(links, 'Problem/Incident', 'P-1')).toBe('reversed');
    expect(findReversedLinkId(links, 'Problem/Incident', 'P-1')).toBe('9');
  });
  it('ignores links of other types', () => {
    expect(linkDirection([{ id: '9', type: { name: 'Blocks' }, inwardIssue: { key: 'P-1' } }], 'Problem/Incident', 'P-1')).toBe(
      'missing',
    );
  });
});

describe('version matching', () => {
  it('normalises common tag styles', () => {
    expect(normaliseVersion('v2.3.0')).toBe('2.3.0');
    expect(normaliseVersion('rel/commons-lang-3.12.0')).toBe('3.12.0');
    expect(normaliseVersion('LANG_3_8_1')).toBe('3.8.1');
    expect(versionNameForTag('rel/commons-lang-3.20.0')).toBe('3.20.0');
    expect(versionNameForTag('nightly')).toBe('nightly');
    expect(normaliseVersion('1.0.0-rc1')).toBe('1.0.0-rc1');
  });
  it('matches tags to project versions', () => {
    const r = matchVersions(['v1.1', 'v1.2', 'v2.0'], [
      { id: '10', name: '1.1' },
      { id: '11', name: 'Release 1.2' },
    ]);
    expect(r.matched.map((m) => m.version.id)).toEqual(['10', '11']);
    expect(r.unmatched).toEqual(['v2.0']);
  });
});

describe('panel helpers', () => {
  it('skips rejected candidates', () => {
    expect(currentCandidateIndex(['a', 'b', 'c'], ['a'])).toBe(1);
    expect(currentCandidateIndex(['a'], ['a'])).toBe(-1);
  });
  it('builds valid ADF with links and code marks, dropping empty text nodes', () => {
    const doc = adf(['plain', [{ text: '' }, { text: 'abc', href: 'https://x', code: true }]]);
    expect(doc.content[1]!.content).toEqual([
      { type: 'text', text: 'abc', marks: [{ type: 'link', attrs: { href: 'https://x' } }, { type: 'code' }] },
    ]);
  });
  it('accepts real issue keys only', () => {
    expect(isIssueKey('LANG-1234')).toBe(true);
    expect(isIssueKey('lang-1')).toBe(false);
    expect(isIssueKey('X-1')).toBe(false);
    expect(isIssueKey(undefined)).toBe(false);
  });
  it('trims large reports to storage-safe sizes', () => {
    const candidate = {
      commit: 'a'.repeat(40),
      title: 't'.repeat(1000),
      author: 'a',
      date: '2020-01-01',
      issueKeys: Array.from({ length: 9 }, (_, i) => `P-${i + 1}`),
      confidence: 'low' as const,
      share: 0.1,
      lineCount: 1,
      evidence: Array.from({ length: 40 }, (_, i) => ({ path: 'p', line: i, text: 'x'.repeat(500) })),
    };
    const big = {
      candidates: Array.from({ length: 9 }, () => candidate),
      affectsVersions: Array.from({ length: 80 }, (_, i) => `v${i}`),
      missingFixBranches: Array.from({ length: 50 }, (_, i) => `b${i}`),
    } as unknown as OriginReport;
    const t = trimReport(big);
    expect(t.candidates).toHaveLength(5);
    expect(t.candidates[0]!.evidence).toHaveLength(12);
    expect(t.candidates[0]!.evidence[0]!.text).toHaveLength(200);
    expect(t.affectsVersions).toHaveLength(50);
    expect(t.affectsVersions.at(-1)).toBe('v79');
    expect(t.missingFixBranches).toHaveLength(30);
    expect(JSON.stringify(t).length).toBeLessThan(240 * 1024);
  });
});

describe('per-candidate releases', () => {
  const r = {
    affectsVersions: ['v1'],
    missingFixBranches: ['b1'],
    candidates: [{ commit: 'a' }, { commit: 'b', exposure: { affectsVersions: ['v2'], missingFixBranches: [] } }, { commit: 'c' }],
  };
  it('falls back to the top-level lists only for the first candidate', () => {
    expect(exposureOf(r, 'a')).toEqual({ affectsVersions: ['v1'], missingFixBranches: ['b1'] });
    expect(exposureOf(r, 'b')).toEqual({ affectsVersions: ['v2'], missingFixBranches: [] });
    expect(exposureOf(r, 'c')).toBeNull();
    expect(exposureOf(r, 'zzz')).toBeNull();
  });
});
