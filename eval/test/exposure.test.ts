import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The README's release-and-branch table must match eval/exposure/results.json, and the frozen sample must not change.
const root = join(__dirname, '..', '..');
const results = JSON.parse(readFileSync(join(root, 'eval/exposure/results.json'), 'utf8'));
const readme = readFileSync(join(root, 'README.md'), 'utf8');

describe('release and branch check', () => {
  it('keeps the frozen sample unchanged', () => {
    const body = readFileSync(join(root, 'eval/exposure/sample.json'), 'utf8');
    const frozen = readFileSync(join(root, 'eval/exposure/SAMPLE.sha256'), 'utf8').split(' ')[0];
    expect(createHash('sha256').update(body).digest('hex')).toBe(frozen);
    expect(results.sampleSha256).toBe(frozen);
  });

  it('README table matches the results file', () => {
    const b = results.branches;
    const r = results.releases;
    expect(readme).toContain(`| Fixes in the sample | ${results.fixes} |`);
    expect(readme).toContain(`${results.fixesWithEmptyAffectsVersions} of ${results.fixes} (`);
    expect(readme).toContain(`${results.fixes - results.noCandidate} of ${results.fixes} |`);
    expect(readme).toContain(`**${b.agreeMissing + b.agreeBackported} of ${b.pairs} (${b.agreement}%)**: ${b.agreeMissing} branches still missing the fix, ${b.agreeBackported} backports recognised`);
    expect(readme).toContain(`**${r.recordedFound} of ${r.recordedMappable} (${r.coverage}%)**, across ${r.fixesWithRecordedAffects} fixes`);
  });
});
