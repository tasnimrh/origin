import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The README's accuracy section is generated from eval/results.json and must not drift.

const root = join(__dirname, '..', '..');

interface SystemMetrics {
  top1Accuracy: number;
  top3Accuracy: number;
  setPrecision: number;
  setRecall: number;
  noAnswer: number;
}
interface Results {
  manifest: Record<string, string>;
  totals: { selected: number; evaluated: number; unavailable: number; errors: number };
  systems: Record<'origin' | 'b-szz' | 'naive', SystemMetrics>;
  cases: { status: string; truth: string[]; systems: Record<string, { ranked: string[] }> }[];
}

const results = JSON.parse(readFileSync(join(root, 'eval/results.json'), 'utf8')) as Results;
const readme = readFileSync(join(root, 'README.md'), 'utf8');

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

export function renderTable(r: Results): string {
  const rows: [string, SystemMetrics][] = [
    ['Origin', r.systems.origin],
    ['B-SZZ (plain `git blame`)', r.systems['b-szz']],
    ['Last commit to touch the file', r.systems.naive],
  ];
  return [
    '| System | Top-1 accuracy | Top-3 accuracy | Set precision | Set recall | No answer |',
    '|---|---|---|---|---|---|',
    ...rows.map(
      ([name, m]) =>
        `| ${name} | ${pct(m.top1Accuracy)} | ${pct(m.top3Accuracy)} | ${pct(m.setPrecision)} | ${pct(m.setRecall)} | ${m.noAnswer} |`,
    ),
    '',
    `${r.totals.evaluated} of ${r.totals.selected} frozen cases evaluated; ${r.totals.unavailable} unavailable (repository too large or gone), ${r.totals.errors} errors.`,
  ].join('\n');
}

describe('published results', () => {
  it('were produced from the frozen set', () => {
    const manifest = JSON.parse(readFileSync(join(root, 'eval/MANIFEST.json'), 'utf8')) as { files: Record<string, string> };
    expect(results.manifest).toEqual(manifest.files);
  });

  it('README table matches eval/results.json', () => {
    const block = /<!-- results:start -->\n([\s\S]*?)\n<!-- results:end -->/.exec(readme)?.[1];
    expect(block).toBe(renderTable(results));
  });

  it('README head-to-head counts match the per-case results', () => {
    const ok = results.cases.filter((c) => c.status === 'ok');
    const hit = (c: Results['cases'][number], s: string) => {
      const first = c.systems[s]?.ranked[0];
      return first !== undefined && c.truth.includes(first);
    };
    const count = (f: (c: Results['cases'][number]) => boolean) => ok.filter(f).length;
    const top1 = count((c) => hit(c, 'origin'));
    expect(readme).toContain(`right ${top1} times out of ${ok.length}`);
    expect(readme).toContain(`${count((c) => hit(c, 'origin') && !hit(c, 'naive'))} times, and the reverse happened ${count((c) => !hit(c, 'origin') && hit(c, 'naive'))} times`);
    const ob = count((c) => hit(c, 'origin') && !hit(c, 'b-szz'));
    const bo = count((c) => !hit(c, 'origin') && hit(c, 'b-szz'));
    expect(readme).toContain(`all but ${ob + bo} cases (${ob} to ${bo})`);
  });
});
