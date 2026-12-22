import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyze, matchesBranch, matchesTag } from '../src/index.js';

let repo: string;
let day = 0;

function g(...args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
}

function commit(message: string, files: Record<string, string>, author = 'Dev One <one@example.com>'): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
    g('add', path);
  }
  day += 1;
  const date = `2024-01-${String(day).padStart(2, '0')}T12:00:00Z`;
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', message, `--author=${author}`, `--date=${date}`], {
    env: { ...process.env, GIT_COMMITTER_DATE: date },
  });
  return g('rev-parse', 'HEAD');
}

const ids: Record<string, string> = {};

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'origin-test-'));
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'Test');
  g('config', 'user.email', 'test@example.com');

  ids.initial = commit('PROJ-1 initial pricing module', {
    'src/pricing.js': [
      'export function total(items) {',
      '  let sum = 0;',
      '  for (const i of items) {',
      '    sum += i.price * i.qty;',
      '  }',
      '  return sum;',
      '}',
      '',
      'export function discount(sum) {',
      '  return sum;',
      '}',
    ].join('\n'),
    'README.md': '# shop\n',
  });
  g('tag', 'v1.0');

  // The bug: discount compares with > instead of >=.
  ids.bug = commit(
    'PROJ-7 add bulk discount',
    {
      'src/pricing.js': [
        'export function total(items) {',
        '  let sum = 0;',
        '  for (const i of items) {',
        '    sum += i.price * i.qty;',
        '  }',
        '  return sum;',
        '}',
        '',
        'export function discount(sum) {',
        '  if (sum > 100) {',
        '    return sum * 0.9;',
        '  }',
        '  return sum;',
        '}',
      ].join('\n'),
    },
    'Dev Two <two@example.com>',
  );
  g('tag', 'v1.1');

  // A whitespace-only reformat touching the buggy line: plain blame blames this.
  ids.reformat = commit('PROJ-8 reformat', {
    'src/pricing.js': [
      'export function total(items) {',
      '  let sum = 0;',
      '  for (const i of items) {',
      '    sum += i.price * i.qty;',
      '  }',
      '  return sum;',
      '}',
      '',
      'export function discount(sum) {',
      '  if (sum  >  100) {',
      '    return sum * 0.9;',
      '  }',
      '  return sum;',
      '}',
    ].join('\n'),
  });
  g('tag', 'v1.2');
  g('branch', 'release/1.2');
  g('branch', 'release/1.2-patched');
  g('branch', 'release/1.2-backport');

  ids.fix = commit('PROJ-9 fix discount threshold', {
    'src/pricing.js': [
      'export function total(items) {',
      '  let sum = 0;',
      '  for (const i of items) {',
      '    sum += i.price * i.qty;',
      '  }',
      '  return sum;',
      '}',
      '',
      'export function discount(sum) {',
      '  // Orders of exactly 100 qualify.',
      '  if (sum >= 100) {',
      '    return sum * 0.9;',
      '  }',
      '  return sum;',
      '}',
    ].join('\n'),
    'test/pricing.test.js': 'test("x", () => {});\n',
  });
  g('tag', 'v1.3');

  // Cherry-pick the fix onto one release branch only.
  g('checkout', '-q', 'release/1.2-patched');
  execFileSync('git', ['-C', repo, 'cherry-pick', ids.fix!], { stdio: 'ignore' });
  g('tag', 'v1.2.1');
  // A hand-adapted backport on another branch: different patch, same issue key.
  g('checkout', '-q', 'release/1.2-backport');
  commit('Backport PROJ-9: discount threshold for the 1.2 line', {
    'src/pricing.js': [
      'export function total(items) {',
      '  let sum = 0;',
      '  for (const i of items) {',
      '    sum += i.price * i.qty;',
      '  }',
      '  return sum;',
      '}',
      '',
      'export function discount(sum) {',
      '  if (sum  >=  100) {',
      '    return sum * 0.9;',
      '  }',
      '  return sum;',
      '}',
    ].join('\n'),
  });
  g('tag', 'v1.2.2');
  g('checkout', '-q', 'main');
});

afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('analyze', () => {
  it('finds the introducing commit past a whitespace-only reformat', async () => {
    const report = await analyze({ repo, fix: ids.fix! });
    expect(report.fix.issueKey).toBe('PROJ-9');
    expect(report.mode).toBe('removed-lines');
    expect(report.candidates[0]!.commit).toBe(ids.bug);
    expect(report.candidates[0]!.issueKeys).toEqual(['PROJ-7']);
    expect(report.candidates[0]!.evidence[0]).toMatchObject({ path: 'src/pricing.js', line: 10 });
  });

  it('plain B-SZZ blames the reformat instead (the baseline mistake)', async () => {
    const report = await analyze({ repo, fix: ids.fix!, strategy: 'b-szz', skipReleaseInfo: true });
    expect(report.candidates[0]!.commit).toBe(ids.reformat);
  });

  it('lists versions that shipped the bug but not the fix, skipping releases with a backport', async () => {
    const report = await analyze({ repo, fix: ids.fix! });
    expect(report.affectsVersions).toEqual(['v1.1', 'v1.2']);
    // The same lists are kept per candidate, so the panel can follow the selected candidate.
    expect(report.candidates[0]!.exposure).toEqual({ affectsVersions: report.affectsVersions, missingFixBranches: report.missingFixBranches });
  });

  it('lists release branches still missing the fix, recognising cherry-picks and keyed backports', async () => {
    const report = await analyze({ repo, fix: ids.fix! });
    expect(report.missingFixBranches).toEqual(['release/1.2']);
  });

  it('checks that the fix applies cleanly to each branch still missing it', async () => {
    const report = await analyze({ repo, fix: ids.fix! });
    expect(report.backports).toEqual([{ branch: 'release/1.2', applies: 'clean', conflictedFiles: [] }]);
  });

  it('names the conflicting files when the fix does not apply to a branch as is', async () => {
    g('checkout', '-q', '-b', 'release/1.2-diverged', 'release/1.2');
    commit('Cap the discount on the 1.2 line', {
      'src/pricing.js': [
        'export function total(items) {',
        '  let sum = 0;',
        '  for (const i of items) {',
        '    sum += i.price * i.qty;',
        '  }',
        '  return sum;',
        '}',
        '',
        'export function discount(sum) {',
        '  if (sum  >  100 && sum < 10000) {',
        '    return sum * 0.9;',
        '  }',
        '  return sum;',
        '}',
      ].join('\n'),
    });
    g('checkout', '-q', 'main');
    try {
      const report = await analyze({ repo, fix: ids.fix! });
      expect(report.missingFixBranches).toEqual(['release/1.2', 'release/1.2-diverged']);
      expect(report.backports).toEqual([
        { branch: 'release/1.2', applies: 'clean', conflictedFiles: [] },
        { branch: 'release/1.2-diverged', applies: 'conflict', conflictedFiles: ['src/pricing.js'] },
      ]);
      // The check writes nothing: the branch still points where it did.
      expect(g('log', '-1', '--format=%s', 'release/1.2-diverged')).toBe('Cap the discount on the 1.2 line');
    } finally {
      g('branch', '-D', 'release/1.2-diverged');
    }
  });

  it('marks a merge-commit fix, so the backport command picks it against its first parent', async () => {
    const before = g('rev-parse', `${ids.fix!}^`);
    g('checkout', '-q', '-b', 'topic-fix', before);
    g('cherry-pick', ids.fix!);
    g('checkout', '-q', '-b', 'merged-main', before);
    g('merge', '-q', '--no-ff', '-m', 'Merge PROJ-9 fix', 'topic-fix');
    const merge = g('rev-parse', 'HEAD');
    g('checkout', '-q', 'main');
    try {
      const report = await analyze({ repo, fix: merge, branchPatterns: ['release/*'] });
      expect(report.fix.merge).toBe(true);
      expect(report.backports).toEqual([{ branch: 'release/1.2', applies: 'clean', conflictedFiles: [] }]);
      g('checkout', '-q', '-b', 'backport-try', 'release/1.2');
      // Without -m 1 git refuses a merge commit; with it the pick succeeds, as the check said.
      expect(() => execFileSync('git', ['-C', repo, 'cherry-pick', '-x', merge], { stdio: 'pipe' })).toThrow();
      g('cherry-pick', '-x', '-m', '1', merge);
      expect(g('log', '-1', '--format=%s')).toBe('Merge PROJ-9 fix');
      expect((await analyze({ repo, fix: ids.fix! })).fix.merge).toBeUndefined();
    } finally {
      g('checkout', '-q', 'main');
      for (const b of ['backport-try', 'merged-main', 'topic-fix']) g('branch', '-q', '-D', b);
    }
  });

  it('leaves the backport check out when asked to skip it, or when no branch is missing the fix', async () => {
    expect((await analyze({ repo, fix: ids.fix!, skipBackportCheck: true })).backports).toBeUndefined();
    expect((await analyze({ repo, fix: ids.fix!, branchPatterns: ['nothing/*'] })).backports).toBeUndefined();
  });

  it('ignores test files and comment lines', async () => {
    const report = await analyze({ repo, fix: ids.fix! });
    expect(report.stats.filesChanged).toBe(2);
    expect(report.stats.filesTraced).toBe(1);
  });

  it('falls back to adjacent lines when a fix only adds code', async () => {
    const addOnly = commit('PROJ-10 guard against empty cart', {
      'src/pricing.js': [
        'export function total(items) {',
        '  let sum = 0;',
        '  if (!items) return 0;',
        '  for (const i of items) {',
        '    sum += i.price * i.qty;',
        '  }',
        '  return sum;',
        '}',
        '',
        'export function discount(sum) {',
        '  // Orders of exactly 100 qualify.',
        '  if (sum >= 100) {',
        '    return sum * 0.9;',
        '  }',
        '  return sum;',
        '}',
      ].join('\n'),
    });
    const report = await analyze({ repo, fix: addOnly });
    expect(report.mode).toBe('adjacent-lines');
    expect(report.candidates[0]!.commit).toBe(ids.initial);
    expect(report.candidates[0]!.confidence).toBe('low');
  });

  it('respects the report date filter', async () => {
    const report = await analyze({ repo, fix: ids.fix!, reportedAt: new Date('2024-01-01T13:00:00Z'), skipReleaseInfo: true });
    expect(report.candidates.every((c) => c.commit !== ids.bug)).toBe(true);
  });
});

describe('matchesBranch', () => {
  it('matches local and remote spellings', () => {
    expect(matchesBranch('release/2.x', ['release/*'])).toBe(true);
    expect(matchesBranch('origin/release/2.x', ['release/*'])).toBe(true);
    expect(matchesBranch('main', ['release/*'])).toBe(false);
    expect(matchesBranch('origin/3.x', ['*.x'])).toBe(true);
  });
});

describe('matchesTag', () => {
  it('accepts every tag without a pattern', () => {
    expect(matchesTag('anything', undefined)).toBe(true);
  });
  it('supports several globs and exclusions', () => {
    const spec = 'rel/commons-lang-*, commons-lang-*, LANG_*, !*RC*, !*_B?';
    expect(matchesTag('rel/commons-lang-3.12.0', spec)).toBe(true);
    expect(matchesTag('LANG_3_1', spec)).toBe(true);
    expect(matchesTag('LANG_3_0_RC1', spec)).toBe(false);
    expect(matchesTag('LANG_3_0_B2', spec)).toBe(false);
    expect(matchesTag('STRUTS_1', spec)).toBe(false);
  });
  it('treats an exclusion-only list as "all but these"', () => {
    expect(matchesTag('v1.0', '!*-rc*')).toBe(true);
    expect(matchesTag('v1.0-rc1', '!*-rc*')).toBe(false);
  });
});
