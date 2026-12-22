import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The README's backport table must match eval/backport/results.json, which covers every "still missing" branch.
const root = join(__dirname, '..', '..');
const results = JSON.parse(readFileSync(join(root, 'eval/backport/results.json'), 'utf8'));
const exposure = JSON.parse(readFileSync(join(root, 'eval/exposure/results.json'), 'utf8'));
const readme = readFileSync(join(root, 'README.md'), 'utf8');

describe('backport check', () => {
  it('covers exactly the branches the exposure check found still missing a fix', () => {
    expect(results.cases).toBe(exposure.branches.agreeMissing);
    expect(results.clean + results.conflict).toBe(results.cases);
    expect(results.rows.filter((r: { clean: boolean }) => r.clean).length).toBe(results.clean);
  });

  it('README table matches the results file', () => {
    const sizes = results.rows.filter((r: { clean: boolean }) => !r.clean).map((r: { conflictedFiles: string[] }) => r.conflictedFiles.length);
    expect(readme).toContain(`| Real branches still missing a fix | ${results.cases} |`);
    expect(readme).toContain(`| **The fix applies cleanly** | **${results.clean} of ${results.cases} (${results.cleanShare}%)** |`);
    expect(readme).toContain(`| The fix conflicts, in ${Math.min(...sizes)} to ${Math.max(...sizes)} files | ${results.conflict} of ${results.cases} |`);
  });
});
