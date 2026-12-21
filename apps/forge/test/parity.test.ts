import { describe, expect, it } from 'vitest';
import * as core from '../../../packages/core/src/index';
import * as forgeReport from '../src/lib/report';
import * as forgeSig from '../src/lib/signature';

// The Forge app keeps its own copy of the report schema and signature code
// because it is bundled separately. These tests fail if the copies drift.

const report = {
  schema: 'origin.report/1',
  generatedAt: '2026-12-20T00:00:00Z',
  repository: { name: 'demo' },
  fix: { commit: 'a'.repeat(40), title: 'fix', author: 'x', date: '2026-01-01', issueKey: 'DEMO-1' },
  mode: 'removed-lines',
  candidates: [
    {
      commit: 'b'.repeat(40),
      title: 'bug',
      author: 'y',
      date: '2025-01-01',
      issueKeys: ['DEMO-0'],
      confidence: 'high',
      share: 1,
      lineCount: 2,
      evidence: [{ path: 'a.js', line: 1, text: 'x' }],
    },
  ],
  affectsVersions: ['v1'],
  missingFixBranches: [],
  stats: { filesChanged: 1, filesTraced: 1, linesTraced: 2, linesSkipped: 0 },
};

const variants: unknown[] = [
  report,
  null,
  'text',
  { ...report, schema: 'other' },
  { ...report, fix: { ...report.fix, commit: 'nothex' } },
  { ...report, fix: { ...report.fix, issueKey: 5 } },
  { ...report, fix: { ...report.fix, issueKey: null } },
  { ...report, candidates: 'no' },
  { ...report, candidates: [{ ...report.candidates[0], commit: 'zz' }] },
  { ...report, candidates: [{ ...report.candidates[0], evidence: null }] },
  { ...report, affectsVersions: undefined },
  { ...report, missingFixBranches: 'x' },
  { ...report, candidates: [{ commit: 'b'.repeat(40), evidence: [] }] },
  { ...report, candidates: [{ ...report.candidates[0], exposure: { affectsVersions: ['v1'], missingFixBranches: [] } }] },
  { ...report, candidates: [{ ...report.candidates[0], exposure: { affectsVersions: 1 } }] },
  { ...report, backports: [{ branch: 'r1', applies: 'clean', conflictedFiles: [] }] },
  { ...report, backports: [{ branch: 'r1', applies: 'conflict', conflictedFiles: ['a.js'] }] },
  { ...report, backports: [{ branch: 'r1', applies: 'other', conflictedFiles: [] }] },
  { ...report, backports: {} },
  { ...report, stats: {} },
  { ...report, mode: 'x' },
];

describe('Forge copies match the core package', () => {
  it('validateReport gives the same verdict', () => {
    for (const v of variants) {
      const a = core.validateReport(v);
      const b = forgeReport.validateReport(v);
      expect(b.ok).toBe(a.ok);
      if (!a.ok && !b.ok) expect(b.error).toBe(a.error);
    }
  });

  it('schema id and header names match', () => {
    expect(forgeReport.REPORT_SCHEMA).toBe(core.REPORT_SCHEMA);
    expect(forgeSig.SIGNATURE_HEADER).toBe(core.SIGNATURE_HEADER);
    expect(forgeSig.TIMESTAMP_HEADER).toBe(core.TIMESTAMP_HEADER);
    expect(forgeSig.MAX_SKEW_MS).toBe(core.MAX_SKEW_MS);
  });

  it('a signature from the runner verifies in the app, and tampering fails', () => {
    const now = Date.parse('2026-12-20T12:00:00Z');
    const timestamp = String(now);
    const body = JSON.stringify(report);
    const signature = core.sign('s3cret', timestamp, body);
    expect(forgeSig.sign('s3cret', timestamp, body)).toBe(signature);
    expect(forgeSig.verify({ secret: 's3cret', timestamp, signature, body, nowMs: now })).toEqual({ ok: true });
    expect(forgeSig.verify({ secret: 's3cret', timestamp, signature, body: body + ' ', nowMs: now }).ok).toBe(false);
    expect(forgeSig.verify({ secret: 'other', timestamp, signature, body, nowMs: now }).ok).toBe(false);
    expect(forgeSig.verify({ secret: 's3cret', timestamp, signature, body, nowMs: now + 10 * 60 * 1000 })).toEqual({
      ok: false,
      reason: 'stale',
    });
    for (const v of [{ secret: 's', timestamp: undefined, signature, body, nowMs: now }]) {
      expect(forgeSig.verify(v).ok).toBe(core.verify(v).ok);
    }
  });

  it('reads headers case-insensitively, as Forge web triggers deliver them', () => {
    expect(forgeSig.header({ 'X-Origin-Signature': ['abc'] }, 'x-origin-signature')).toBe('abc');
    expect(forgeSig.header({ 'x-origin-timestamp': '123' }, 'x-origin-timestamp')).toBe('123');
    expect(forgeSig.header({}, 'x-origin-timestamp')).toBeUndefined();
  });
});
