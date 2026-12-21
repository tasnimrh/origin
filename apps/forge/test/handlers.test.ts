import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sign } from '../src/lib/signature';

// In-memory stand-ins for Forge storage and the Jira REST helpers.
const store = new Map<string, unknown>();
const secrets = new Map<string, unknown>();

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (k: string) => store.get(k),
    set: async (k: string, v: unknown) => void store.set(k, v),
    delete: async (k: string) => void store.delete(k),
    getSecret: async (k: string) => secrets.get(k),
    setSecret: async (k: string, v: unknown) => void secrets.set(k, v),
    query: () => {
      let prefix = '';
      const q = {
        where: (_p: string, c: { prefix: string }) => ((prefix = c.prefix), q),
        limit: () => q,
        cursor: () => q,
        getMany: async () => ({
          results: [...store.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
        }),
      };
      return q;
    },
  },
  WhereConditions: { beginsWith: (prefix: string) => ({ prefix }) },
}));

vi.mock('@forge/api', () => ({ webTrigger: { getUrl: async () => 'https://example.invalid/trigger' } }));

const definitions: Record<string, (req: { payload: unknown; context: unknown }) => Promise<unknown>> = {};
vi.mock('@forge/resolver', () => ({
  default: class {
    define(name: string, fn: (req: { payload: unknown; context: unknown }) => Promise<unknown>) {
      definitions[name] = fn;
    }
    getDefinitions() {
      return definitions;
    }
  },
}));

interface Link {
  id: string;
  type: { name: string };
  inwardIssue?: { key: string };
  outwardIssue?: { key: string };
}
const jiraState = {
  issues: new Set(['BUG-1', 'ORIG-1']),
  links: [] as Link[],
  comments: [] as unknown[],
  canEdit: true,
  storesReversed: false,
  nextLink: 1,
  nextIssue: 1,
  bulkCalls: 0,
  failBulkAfter: null as number | null,
  created: [] as { summary: string; issueTypeId: string; description: unknown }[],
  searchHits: [] as { key: string; fields: { summary: string } }[],
};

vi.mock('../src/jira', () => ({
  JiraError: class extends Error {},
  getIssue: async (_who: string, key: string) =>
    jiraState.issues.has(key)
      ? { key, fields: { summary: `summary ${key}`, project: { id: '100', key: 'DEMO' }, issuelinks: jiraState.links, versions: [] } }
      : null,
  canEditIssue: async () => jiraState.canEdit,
  isJiraAdmin: async () => true,
  linkTypes: async () => [
    { id: '4', name: 'Problem/Incident', inward: 'is caused by', outward: 'causes' },
    { id: '5', name: 'Relates', inward: 'relates to', outward: 'relates to' },
  ],
  // Records the link from the bug's point of view; storesReversed simulates Jira storing it the other way round.
  createLink: async (typeName: string, inwardKey: string, outwardKey: string) => {
    const other = inwardKey === 'BUG-1' ? outwardKey : inwardKey;
    const bugIsInward = inwardKey === 'BUG-1';
    const shownAsInward = jiraState.storesReversed ? !bugIsInward : bugIsInward;
    jiraState.links.push(
      shownAsInward
        ? { id: String(jiraState.nextLink++), type: { name: typeName }, inwardIssue: { key: other } }
        : { id: String(jiraState.nextLink++), type: { name: typeName }, outwardIssue: { key: other } },
    );
  },
  deleteLink: async (id: string) => {
    jiraState.links = jiraState.links.filter((l) => l.id !== id);
  },
  addComment: async (_key: string, body: unknown) => void jiraState.comments.push(body),
  projectVersions: async () => [],
  createVersion: async (_p: string, name: string) => ({ id: `v-${name}`, name }),
  addAffectsVersions: async () => undefined,
  getProject: async (key: string) =>
    key === 'DEMO'
      ? { id: '10000', key: 'DEMO', name: 'Demo', issueTypes: [{ id: '1', name: 'Bug', subtask: false }, { id: '2', name: 'Task', subtask: false }] }
      : null,
  createIssue: async (_projectId: string, issueTypeId: string, summary: string, description: unknown) => {
    const key = `DEMO-${jiraState.nextIssue++}`;
    jiraState.created.push({ summary, issueTypeId, description });
    jiraState.issues.add(key);
    return key;
  },
  searchIssues: async () => jiraState.searchHits,
  createIssuesBulk: async (issues: unknown[]) => {
    jiraState.bulkCalls += 1;
    if (jiraState.failBulkAfter !== null && jiraState.bulkCalls > jiraState.failBulkAfter) throw new Error('timeout');
    return issues.map(() => `DEMO-${jiraState.nextIssue++}`);
  },
}));

const { ingest, lookup, openExposure, backportPlan } = await import('../src/index');

const report = {
  schema: 'origin.report/1',
  generatedAt: '2026-12-20T00:00:00Z',
  repository: { name: 'demo' },
  fix: { commit: 'a'.repeat(40), title: 'Fix rounding', author: 'x', date: '2026-01-01', issueKey: 'BUG-1' },
  mode: 'removed-lines',
  candidates: [
    {
      commit: 'b'.repeat(40),
      title: 'Add bulk discount',
      author: 'y',
      date: '2025-01-01',
      issueKeys: ['ORIG-1'],
      confidence: 'high',
      share: 1,
      lineCount: 2,
      evidence: [{ path: 'a.js', line: 1, text: 'if (qty > 10)' }],
    },
  ],
  affectsVersions: ['v1.1'],
  missingFixBranches: ['release/1.1'],
  stats: { filesChanged: 1, filesTraced: 1, linesTraced: 2, linesSkipped: 0 },
};

function signed(body: string, secret = 'k') {
  const ts = String(Date.now());
  return { method: 'POST', body, headers: { 'X-Origin-Timestamp': [ts], 'X-Origin-Signature': [sign(secret, ts, body)] } };
}

const panelContext = { accountId: 'acc-1', moduleKey: 'origin-panel', extension: { issue: { key: 'BUG-1' } } };

beforeEach(() => {
  store.clear();
  secrets.clear();
  jiraState.links = [];
  jiraState.comments = [];
  jiraState.canEdit = true;
  jiraState.storesReversed = false;
  jiraState.created = [];
  jiraState.searchHits = [];
});

describe('ingest web trigger', () => {
  it('refuses reports until a secret is set', async () => {
    const r = await ingest(signed(JSON.stringify(report)));
    expect(r.statusCode).toBe(503);
  });

  it('rejects unsigned, wrongly signed and malformed bodies', async () => {
    secrets.set('ingest-secret', 'k');
    expect((await ingest({ method: 'POST', body: '{}', headers: {} })).statusCode).toBe(401);
    expect((await ingest(signed(JSON.stringify(report), 'wrong'))).statusCode).toBe(401);
    expect((await ingest(signed('not json'))).statusCode).toBe(400);
    expect((await ingest(signed(JSON.stringify({ ...report, schema: 'x' })))).statusCode).toBe(422);
    expect((await ingest(signed(JSON.stringify({ ...report, fix: { ...report.fix, issueKey: null } })))).statusCode).toBe(422);
    expect((await ingest(signed(JSON.stringify({ ...report, fix: { ...report.fix, issueKey: 'NOPE-9' } })))).statusCode).toBe(404);
    expect((await ingest({ method: 'GET', headers: {} })).statusCode).toBe(405);
    expect(store.size).toBe(0);
  });

  it('stores a valid signed report under the bug key', async () => {
    secrets.set('ingest-secret', 'k');
    const r = await ingest(signed(JSON.stringify(report)));
    expect(r.statusCode).toBe(200);
    expect(store.get('report:BUG-1')).toMatchObject({ fix: { issueKey: 'BUG-1' } });
  });
});

describe('panel actions', () => {
  beforeEach(() => {
    store.set('report:BUG-1', report);
  });

  it('confirm links the bug as "is caused by" the origin issue and comments', async () => {
    const decision = (await definitions.confirmCause!({ payload: { commit: 'b'.repeat(40) }, context: panelContext })) as {
      confirmed: { linkedTo: string; causal: boolean };
    };
    expect(decision.confirmed).toMatchObject({ linkedTo: 'ORIG-1', causal: true });
    expect(jiraState.links).toEqual([{ id: '1', type: { name: 'Problem/Incident' }, inwardIssue: { key: 'ORIG-1' } }]);
    expect(jiraState.comments).toHaveLength(1);
  });

  it('repairs the link when Jira stores it the other way round', async () => {
    jiraState.storesReversed = true;
    await definitions.confirmCause!({ payload: { commit: 'b'.repeat(40) }, context: panelContext });
    expect(jiraState.links).toHaveLength(1);
    expect(jiraState.links[0]!.inwardIssue).toEqual({ key: 'ORIG-1' });
  });

  it('refuses to write without edit permission', async () => {
    jiraState.canEdit = false;
    await expect(definitions.confirmCause!({ payload: { commit: 'b'.repeat(40) }, context: panelContext })).rejects.toThrow(
      /permission/,
    );
    expect(jiraState.links).toHaveLength(0);
  });

  it('ignores an issue key sent in the payload and uses the panel context', async () => {
    await expect(
      definitions.getPanel!({ payload: { issueKey: 'ORIG-1' }, context: { extension: {} } }),
    ).rejects.toThrow(/Jira issue/);
  });

  it('records rejected candidates and rejects unknown ones', async () => {
    const d = (await definitions.rejectCandidate!({ payload: { commit: 'b'.repeat(40) }, context: panelContext })) as {
      rejected: string[];
    };
    expect(d.rejected).toEqual(['b'.repeat(40)]);
    await expect(definitions.rejectCandidate!({ payload: { commit: 'c'.repeat(40) }, context: panelContext })).rejects.toThrow();
  });

  it('admin actions refuse to run from the issue panel', async () => {
    await expect(definitions.rotateSecret!({ payload: {}, context: panelContext })).rejects.toThrow(/administrators/);
    expect(secrets.size).toBe(0);
  });
});

describe('demo loader', () => {
  const adminContext = { accountId: 'acc-1', moduleKey: 'origin-admin' };
  beforeEach(() => {
    jiraState.nextIssue = 1;
    jiraState.bulkCalls = 0;
    jiraState.failBulkAfter = null;
  });

  async function runUntilDone(first = true) {
    let r: { done: boolean; total: number; bugs: string[] } | undefined;
    for (let i = 0; i < 10; i += 1) {
      r = (await definitions.loadDemo!({ payload: { projectKey: 'demo', fresh: first && i === 0 }, context: adminContext })) as typeof r;
      if (r!.done) break;
    }
    return r!;
  }

  it('creates every demo bug and its report, one bulk request per call', async () => {
    const r = await runUntilDone();
    expect(r.done).toBe(true);
    expect(r.bugs).toHaveLength(r.total);
    expect(jiraState.bulkCalls).toBe(2);
    const report = store.get(`report:${r.bugs[0]}`) as { fix: { issueKey: string }; candidates: { issueKeys: string[] }[] };
    expect(report.fix.issueKey).toBe(r.bugs[0]);
    expect(report.candidates[0]!.issueKeys.every((k) => k.startsWith('DEMO-'))).toBe(true);
    const featured = (r as unknown as { featured: { key: string }[] }).featured;
    expect(featured).toHaveLength(2);
    expect(featured.every((f) => r.bugs.includes(f.key))).toBe(true);
  });

  it('never creates duplicates while a load is in progress, even if the admin clicks again', async () => {
    // Three calls finish a load; every one says "fresh", as repeated clicks would.
    for (let i = 0; i < 3; i += 1) {
      await definitions.loadDemo!({ payload: { projectKey: 'DEMO', fresh: true }, context: adminContext });
    }
    expect(jiraState.bulkCalls).toBe(2);
  });

  it('resumes after a failure without creating anything twice', async () => {
    jiraState.failBulkAfter = 1;
    await definitions.loadDemo!({ payload: { projectKey: 'DEMO', fresh: true }, context: adminContext });
    await expect(definitions.loadDemo!({ payload: { projectKey: 'DEMO' }, context: adminContext })).rejects.toThrow();
    jiraState.failBulkAfter = null;
    const issuesBefore = jiraState.nextIssue;
    const r = await runUntilDone(false);
    expect(r.done).toBe(true);
    expect(jiraState.nextIssue - issuesBefore).toBe(r.total);
  });

  it('starts a new set only on a fresh click after a finished load', async () => {
    await runUntilDone();
    const before = jiraState.nextIssue;
    await definitions.loadDemo!({ payload: { projectKey: 'DEMO' }, context: adminContext });
    expect(jiraState.nextIssue).toBe(before);
    const r = await runUntilDone();
    expect(r.done).toBe(true);
    expect(jiraState.nextIssue).toBeGreaterThan(before);
  });

  it('refreshes reports in place when the bundled traces changed since the last load', async () => {
    const first = await runUntilDone();
    const issuesAfterFirst = jiraState.nextIssue;
    // Simulate a load made by an older app version.
    const key = [...store.keys()].find((k) => k.startsWith('demo-progress:'))!;
    store.set(key, { ...(store.get(key) as object), dataVersion: 'old' });
    store.delete(`report:${first.bugs[0]}`);
    const r = await runUntilDone();
    expect(r.done).toBe(true);
    expect(jiraState.nextIssue).toBe(issuesAfterFirst);
    expect(store.get(`report:${first.bugs[0]}`)).toBeTruthy();
  });

  it('refuses to run from the issue panel', async () => {
    await expect(definitions.loadDemo!({ payload: { projectKey: 'DEMO' }, context: panelContext })).rejects.toThrow(/administrators/);
  });
});

describe('Rovo / MCP lookup', () => {
  it('answers only for visible issues and returns the trace per candidate', async () => {
    expect(await lookup({ issueKey: 'SECRET-1' })).toMatch(/not found or you do not have access/);
    expect(await lookup({ issueKey: 'bad key' })).toMatch(/not a Jira issue key/);
    store.set('report:BUG-1', report);
    const out = JSON.parse(await lookup({ issueKey: 'bug-1' }));
    expect(out.candidates[0].issueKeys).toEqual(['ORIG-1']);
    expect(out.candidates[0].branchesMissingTheFix).toEqual(['release/1.1']);
    expect(out.candidates[0].evidenceStrength).toBe('high');
  });

  it('does not name linked tickets the user cannot see', async () => {
    store.set('report:BUG-1', { ...report, candidates: [{ ...report.candidates[0], issueKeys: ['HIDDEN-9', 'ORIG-1'] }] });
    const out = JSON.parse(await lookup({ issueKey: 'BUG-1' }));
    expect(out.candidates[0].issueKeys).toEqual(['ORIG-1']);
  });
});

describe('open exposure tool', () => {
  it('lists only visible bugs whose fix is still missing from a maintained branch', async () => {
    jiraState.issues.add('BUG-2');
    store.set('report:BUG-1', report);
    store.set('report:BUG-2', { ...report, fix: { ...report.fix, issueKey: 'BUG-2' }, missingFixBranches: [] });
    store.set('report:BUG-3', report); // not visible to the user
    store.set('report:OTHER-1', report); // another project
    const out = JSON.parse(await openExposure({ projectKey: 'bug' }));
    expect(out.tracedBugsChecked).toBe(3);
    expect(out.bugs.map((b: { issueKey: string }) => b.issueKey)).toEqual(['BUG-1']);
    expect(out.bugs[0].branchesMissingTheFix).toEqual(['release/1.1']);
    expect(out.bugs[0].causeStatus).toBe('suggested');
    jiraState.issues.delete('BUG-2');
  });

  it('follows rejections and rejects bad project keys', async () => {
    expect(await openExposure({ projectKey: '1 bad' })).toMatch(/not a Jira project key/);
    store.set('report:BUG-1', report);
    store.set('decision:BUG-1', { fixCommit: report.fix.commit, rejected: [report.candidates[0].commit] });
    const out = JSON.parse(await openExposure({ projectKey: 'BUG' }));
    expect(out.bugs).toEqual([]);
  });
});

describe('hardening', () => {
  beforeEach(() => {
    store.set('report:BUG-1', report);
  });

  it('rejects a correctly signed but malformed report without crashing (regression)', async () => {
    secrets.set('ingest-secret', 'k');
    const broken = { ...report, candidates: [{ commit: 'b'.repeat(40), evidence: [] }] };
    const r = await ingest(signed(JSON.stringify(broken)));
    expect(r.statusCode).toBe(422);
    expect(store.get('report:BUG-1')).toEqual(report);
  });

  it('requires edit permission to reject a candidate', async () => {
    jiraState.canEdit = false;
    await expect(definitions.rejectCandidate!({ payload: { commit: 'b'.repeat(40) }, context: panelContext })).rejects.toThrow(
      /permission/,
    );
  });

  it('shows nothing when the user cannot see the issue', async () => {
    store.set('report:HIDDEN-1', { ...report, fix: { ...report.fix, issueKey: 'HIDDEN-1' } });
    const r = (await definitions.getPanel!({ payload: {}, context: { extension: { issue: { key: 'HIDDEN-1' } } } })) as {
      report: unknown;
      denied?: boolean;
    };
    expect(r).toMatchObject({ report: null, denied: true });
  });

  it('reports how many affected versions were applied when some are left for review', async () => {
    const many = Array.from({ length: 22 }, (_, i) => `v1.${i}`);
    store.set('report:BUG-1', { ...report, affectsVersions: many });
    const r = (await definitions.applyVersions!({ payload: {}, context: panelContext })) as {
      applied: number;
      total: number;
      notAttempted: number;
    };
    expect(r).toMatchObject({ applied: 10, total: 22, notAttempted: 12 });
  });

  it('uses the releases of the selected candidate, and refuses when none were worked out', async () => {
    const second = { ...report.candidates[0], commit: 'c'.repeat(40), exposure: { affectsVersions: ['v9.0'], missingFixBranches: [] } };
    const third = { ...report.candidates[0], commit: 'd'.repeat(40) };
    store.set('report:BUG-1', { ...report, candidates: [report.candidates[0], second, third] });
    const r = (await definitions.applyVersions!({ payload: { commit: 'c'.repeat(40) }, context: panelContext })) as {
      decision: { versionsApplied: { names: string[]; commit: string } };
    };
    expect(r.decision.versionsApplied).toMatchObject({ names: ['9.0'], commit: 'c'.repeat(40) });
    await expect(definitions.applyVersions!({ payload: { commit: 'd'.repeat(40) }, context: panelContext })).rejects.toThrow(
      /not available/,
    );
  });
});

describe('backports', () => {
  const withChecks = {
    ...report,
    missingFixBranches: ['release/1.1', 'release/1.2'],
    backports: [
      { branch: 'release/1.1', applies: 'clean', conflictedFiles: [] },
      { branch: 'release/1.2', applies: 'conflict', conflictedFiles: ['a.js'] },
    ],
  };
  const commit = 'b'.repeat(40);

  beforeEach(() => {
    store.set('report:BUG-1', withChecks);
  });

  it('creates one linked Task per branch, with the fix and the cherry-pick check, and comments on the bug', async () => {
    const res = (await definitions.createBackportTask!({ payload: { commit, branch: 'release/1.1' }, context: panelContext })) as { key: string; existed: boolean; linked: boolean };
    expect(res.existed).toBe(false);
    expect(res.linked).toBe(true);
    expect(jiraState.created).toHaveLength(1);
    expect(jiraState.created[0]!.summary).toBe('Backport BUG-1 fix to release/1.1');
    expect(jiraState.created[0]!.issueTypeId).toBe('2');
    const text = JSON.stringify(jiraState.created[0]!.description);
    expect(text).toContain('without a conflict');
    expect(text).toContain(`git cherry-pick -x ${'a'.repeat(40)}`);
    expect(jiraState.links.some((l) => l.type.name === 'Relates')).toBe(true);
    expect(JSON.stringify(jiraState.comments)).toContain(`backport task ${res.key} created for release/1.1`);
  });

  it('never creates a second task for the same branch, even after the record is cleared', async () => {
    const first = (await definitions.createBackportTask!({ payload: { commit, branch: 'release/1.1' }, context: panelContext })) as { key: string };
    const again = (await definitions.createBackportTask!({ payload: { commit, branch: 'release/1.1' }, context: panelContext })) as { key: string; existed: boolean };
    expect(again).toMatchObject({ key: first.key, existed: true });
    store.delete('decision:BUG-1');
    jiraState.searchHits = [{ key: first.key, fields: { summary: 'Backport BUG-1 fix to release/1.1' } }];
    const third = (await definitions.createBackportTask!({ payload: { commit, branch: 'release/1.1' }, context: panelContext })) as { key: string; existed: boolean };
    expect(third).toMatchObject({ key: first.key, existed: true });
    expect(jiraState.created).toHaveLength(1);
  });

  it('refuses branches that are not missing the fix, unknown candidates, and users who cannot edit', async () => {
    await expect(definitions.createBackportTask!({ payload: { commit, branch: 'main' }, context: panelContext })).rejects.toThrow(/not missing the fix/);
    await expect(definitions.createBackportTask!({ payload: { commit: 'c'.repeat(40), branch: 'release/1.1' }, context: panelContext })).rejects.toThrow(/not missing the fix/);
    jiraState.canEdit = false;
    await expect(definitions.createBackportTask!({ payload: { commit, branch: 'release/1.1' }, context: panelContext })).rejects.toThrow(/permission/);
    expect(jiraState.created).toHaveLength(0);
  });

  it('the panel shows backport tasks that still exist', async () => {
    const { key } = (await definitions.createBackportTask!({ payload: { commit, branch: 'release/1.2' }, context: panelContext })) as { key: string };
    const panel = (await definitions.getPanel!({ payload: {}, context: panelContext })) as { backportTasks: Record<string, string> };
    expect(panel.backportTasks).toEqual({ 'release/1.2': key });
    jiraState.issues.delete(key);
    const after = (await definitions.getPanel!({ payload: {}, context: panelContext })) as { backportTasks: Record<string, string> };
    expect(after.backportTasks).toEqual({});
  });

  it('the backport plan tool says per branch whether the fix applies, with commands, and writes nothing', async () => {
    const plan = JSON.parse((await backportPlan({ issueKey: 'bug-1' })) as string);
    expect(plan.branches.map((b: { branch: string; applies: string }) => `${b.branch}:${b.applies}`)).toEqual(['release/1.1:clean', 'release/1.2:conflict']);
    expect(plan.branches[1].conflictedFiles).toEqual(['a.js']);
    expect(plan.branches[0].commands[2]).toBe(`git cherry-pick -x ${'a'.repeat(40)}`);
    expect(plan.cause.status).toBe('suggested');
    expect(jiraState.created).toHaveLength(0);
    expect(jiraState.comments).toHaveLength(0);
  });

  it('the backport plan tool filters by branch, says when a branch is not missing the fix, and hides invisible issues', async () => {
    const one = JSON.parse((await backportPlan({ issueKey: 'BUG-1', branch: 'release/1.2' })) as string);
    expect(one.branches).toHaveLength(1);
    const none = JSON.parse((await backportPlan({ issueKey: 'BUG-1', branch: 'main' })) as string);
    expect(none.missingTheFix).toBe(false);
    expect(await backportPlan({ issueKey: 'NOPE-9' })).toMatch(/not found or you do not have access/);
    expect(await backportPlan({ issueKey: 'not a key' })).toMatch(/is not a Jira issue key/);
  });

  it('reports "unknown" for reports made before the cherry-pick check existed', async () => {
    store.set('report:BUG-1', report);
    const plan = JSON.parse((await backportPlan({ issueKey: 'BUG-1' })) as string);
    expect(plan.branches).toEqual([expect.objectContaining({ branch: 'release/1.1', applies: 'unknown' })]);
  });
});
