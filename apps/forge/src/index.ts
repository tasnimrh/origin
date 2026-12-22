import { createHash, randomBytes } from 'crypto';
import { webTrigger } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import Resolver from '@forge/resolver';
import {
  addAffectsVersions,
  addComment,
  canEditIssue,
  createIssue,
  createIssuesBulk,
  createLink,
  createVersion,
  deleteLink,
  getIssue,
  getProject,
  isJiraAdmin,
  linkTypes,
  projectVersions,
  searchIssues,
} from './jira';
import {
  adf,
  backportCommands,
  backportDescription,
  backportFor,
  backportStatusText,
  backportSummary,
  chooseLinkType,
  chooseRelatesType,
  chooseTaskType,
  exposureOf,
  findReversedLinkId,
  linkDirection,
  matchVersions,
  shortSha,
  versionNameForTag,
} from './lib/logic';
import { isIssueKey, type OriginReport, trimReport, validateReport } from './lib/report';
import { header, SIGNATURE_HEADER, TIMESTAMP_HEADER, verify } from './lib/signature';
import { DEMO_REPORTS } from './demo';

const SECRET_KEY = 'ingest-secret';
const FEATURED_DEMO = [
  { original: 'ZOOKEEPER-5052', label: 'Start here: a ZooKeeper bug whose fix is still missing from the 3.8 branch' },
  { original: 'LANG-1286', label: 'Then try "Not this one" on a commons-lang bug' },
];
const MAX_BODY = 200 * 1024;

export interface Decision {
  fixCommit: string;
  rejected: string[];
  confirmed?: { commit: string; by: string; at: string; linkedTo: string | null; causal: boolean };
  versionsApplied?: { names: string[]; commit?: string; total?: number; by: string; at: string };
  /** Backport tasks Origin created, by branch. */
  backportTasks?: Record<string, { key: string; by: string; at: string }>;
}

const reportKey = (issueKey: string) => `report:${issueKey}`;
const decisionKey = (issueKey: string) => `decision:${issueKey}`;

async function loadDecision(issueKey: string, fixCommit: string): Promise<Decision> {
  const stored = await kvs.get<Decision>(decisionKey(issueKey));
  if (stored && stored.fixCommit === fixCommit) return stored;
  return { fixCommit, rejected: [] };
}

// ---------------------------------------------------------------------------
// Web trigger: receives signed reports from origin-runner in CI.
// ---------------------------------------------------------------------------

interface TriggerRequest {
  method: string;
  body?: string;
  headers: Record<string, string[] | string | undefined>;
}

function reply(statusCode: number, body: Record<string, unknown>) {
  return { statusCode, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(body) };
}

export async function ingest(request: TriggerRequest) {
  if (request.method !== 'POST') return reply(405, { status: 'method-not-allowed' });
  const body = request.body ?? '';
  if (body.length > MAX_BODY) return reply(413, { status: 'too-large' });

  const secret = await kvs.getSecret<string>(SECRET_KEY);
  if (!secret) return reply(503, { status: 'not-configured', hint: 'Generate a secret on the Origin admin page first.' });

  const check = verify({
    secret,
    timestamp: header(request.headers, TIMESTAMP_HEADER),
    signature: header(request.headers, SIGNATURE_HEADER),
    body,
    nowMs: Date.now(),
  });
  if (!check.ok) return reply(401, { status: 'unauthorized', reason: check.reason });

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return reply(400, { status: 'bad-request', reason: 'body is not JSON' });
  }
  const valid = validateReport(parsed);
  if (!valid.ok) return reply(422, { status: 'unprocessable', reason: valid.error });
  const report = valid.report;
  const issueKey = report.fix.issueKey;
  if (!isIssueKey(issueKey)) return reply(422, { status: 'unprocessable', reason: 'report has no Jira issue key' });

  const issue = await getIssue('app', issueKey);
  if (!issue) return reply(404, { status: 'issue-not-found', issueKey });

  await kvs.set(reportKey(issueKey), trimReport(report));
  return reply(200, { status: 'accepted', issueKey, candidates: report.candidates.length });
}

// ---------------------------------------------------------------------------
// Resolvers for the issue panel and the admin page.
// ---------------------------------------------------------------------------

interface ResolverContext {
  accountId?: string;
  moduleKey?: string;
  extension?: { issue?: { key?: string } };
}

const resolver = new Resolver();

function panelIssueKey(context: ResolverContext): string {
  const key = context.extension?.issue?.key;
  if (!isIssueKey(key)) throw new Error('This action only works from a Jira issue.');
  return key;
}

async function requireAdmin(context: ResolverContext): Promise<void> {
  if (context.moduleKey !== 'origin-admin' || !(await isJiraAdmin())) {
    throw new Error('Only Jira administrators can do this, from the Origin admin page.');
  }
}

resolver.define('getPanel', async ({ context }) => {
  const issueKey = panelIssueKey(context as ResolverContext);
  // Show nothing unless the current user can read the issue itself.
  const issue = await getIssue('user', issueKey);
  if (!issue) return { issueKey, report: null, denied: true };
  const report = await kvs.get<OriginReport>(reportKey(issueKey));
  if (!report) return { issueKey, report: null };

  const decision = await loadDecision(issueKey, report.fix.commit);
  const keys = [...new Set(report.candidates.flatMap((c) => c.issueKeys))].slice(0, 15);
  const visible: Record<string, string> = {};
  for (const key of keys) {
    const linked = await getIssue('user', key);
    if (linked) visible[key] = linked.fields.summary;
  }
  return {
    issueKey,
    report,
    decision,
    visibleIssues: visible,
    backportTasks: await visibleBackportTasks(decision),
    canEdit: await canEditIssue(issueKey),
  };
});

/** Backport tasks Origin recorded for this bug that still exist and that the user can see, by branch. */
async function visibleBackportTasks(decision: Decision, branches?: string[]): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const [branch, task] of Object.entries(decision.backportTasks ?? {})) {
    if (branches && !branches.includes(branch)) continue;
    if (await getIssue('user', task.key)) found[branch] = task.key;
  }
  return found;
}

/** An open task with the same summary, for example after "Start over" cleared Origin's record. */
async function existingBackportTask(issueKey: string, projectKey: string, branch: string): Promise<string | null> {
  const summary = backportSummary(issueKey, branch);
  const quoted = summary.replace(/["\\]/g, ' ');
  try {
    const hits = await searchIssues(`project = "${projectKey}" AND summary ~ "\\"${quoted}\\"" AND statusCategory != Done ORDER BY created DESC`);
    return hits.find((h) => h.fields.summary.trim() === summary)?.key ?? null;
  } catch {
    // Search is a second line of defence only; the stored record is the first.
    return null;
  }
}

resolver.define('rejectCandidate', async ({ payload, context }) => {
  const issueKey = panelIssueKey(context as ResolverContext);
  if (!(await canEditIssue(issueKey))) throw new Error('You need permission to edit this issue.');
  const report = await kvs.get<OriginReport>(reportKey(issueKey));
  if (!report) throw new Error('No Origin report for this issue.');
  const commit = String((payload as { commit?: string }).commit ?? '');
  if (!report.candidates.some((c) => c.commit === commit)) throw new Error('Unknown candidate.');
  const decision = await loadDecision(issueKey, report.fix.commit);
  if (!decision.rejected.includes(commit)) decision.rejected.push(commit);
  await kvs.set(decisionKey(issueKey), decision);
  return decision;
});

resolver.define('resetDecision', async ({ context }) => {
  const issueKey = panelIssueKey(context as ResolverContext);
  if (!(await canEditIssue(issueKey))) throw new Error('You need permission to edit this issue.');
  await kvs.delete(decisionKey(issueKey));
  return { ok: true };
});

resolver.define('confirmCause', async ({ payload, context }) => {
  const ctx = context as ResolverContext;
  const issueKey = panelIssueKey(ctx);
  if (!(await canEditIssue(issueKey))) throw new Error('You need permission to edit and link this issue.');
  const report = await kvs.get<OriginReport>(reportKey(issueKey));
  if (!report) throw new Error('No Origin report for this issue.');
  const commit = String((payload as { commit?: string }).commit ?? '');
  const candidate = report.candidates.find((c) => c.commit === commit);
  if (!candidate) throw new Error('Unknown candidate.');

  // Link to the first origin issue the user can actually see.
  let originKey: string | null = null;
  for (const key of candidate.issueKeys) {
    if (key !== issueKey && (await getIssue('user', key))) {
      originKey = key;
      break;
    }
  }

  let causal = false;
  if (originKey) {
    const choice = chooseLinkType(await linkTypes());
    if (!choice) throw new Error('This site has no "causes" or "relates" link type.');
    causal = choice.causal;
    // Best guess first, then read the bug's links back and flip the link if Jira stored it the other way round.
    await createLink(choice.type.name, issueKey, originKey);
    const after = await getIssue('user', issueKey);
    const links = after?.fields.issuelinks ?? [];
    if (causal && linkDirection(links, choice.type.name, originKey) === 'reversed') {
      const wrong = findReversedLinkId(links, choice.type.name, originKey);
      if (wrong) await deleteLink(wrong);
      await createLink(choice.type.name, originKey, issueKey);
    }
  }

  const commitText = candidate.url
    ? [{ text: shortSha(candidate.commit), href: candidate.url, code: true }]
    : [{ text: shortSha(candidate.commit), code: true }];
  await addComment(
    issueKey,
    adf([
      [
        { text: 'Origin: cause confirmed. Introduced by commit ' },
        ...commitText,
        { text: ` "${candidate.title}" (${candidate.author}, ${candidate.date.slice(0, 10)})` },
        { text: originKey ? `, linked to ${originKey}.` : '.' },
      ],
      [{ text: `Evidence: ${candidate.lineCount} of the lines this fix changed were last written by that commit.` }],
    ]),
  );

  const decision = await loadDecision(issueKey, report.fix.commit);
  decision.confirmed = { commit, by: ctx.accountId ?? 'unknown', at: new Date().toISOString(), linkedTo: originKey, causal };
  await kvs.set(decisionKey(issueKey), decision);
  return decision;
});

const MAX_NEW_VERSIONS = 10;

resolver.define('applyVersions', async ({ payload, context }) => {
  const ctx = context as ResolverContext;
  const issueKey = panelIssueKey(ctx);
  if (!(await canEditIssue(issueKey))) throw new Error('You need permission to edit this issue.');
  const report = await kvs.get<OriginReport>(reportKey(issueKey));
  if (!report) throw new Error('No Origin report for this issue.');
  const commit = String((payload as { commit?: string }).commit ?? report.candidates[0]?.commit ?? '');
  const exposure = exposureOf(report, commit);
  if (!exposure) throw new Error('Release analysis is not available for this candidate.');
  if (exposure.affectsVersions.length === 0) throw new Error('No versions to apply.');
  const issue = await getIssue('user', issueKey);
  if (!issue) throw new Error('Issue not found.');

  const existing = await projectVersions(issue.fields.project.id);
  const { matched, unmatched } = matchVersions(exposure.affectsVersions, existing);
  const ids = matched.map((m) => m.version.id);
  const created: string[] = [];
  const failed: string[] = [];
  // Create at most MAX_NEW_VERSIONS missing versions, newest first, so one bug cannot flood a project.
  const toCreate = [...new Map(unmatched.map((t) => [versionNameForTag(t), t])).values()];
  const attempted = toCreate.slice(-MAX_NEW_VERSIONS);
  for (const tag of attempted) {
    try {
      const v = await createVersion(issue.fields.project.id, versionNameForTag(tag));
      ids.push(v.id);
      created.push(v.name);
    } catch {
      failed.push(tag);
    }
  }
  if (ids.length === 0) {
    throw new Error('None of the release tags match a project version, and you may not have permission to create versions.');
  }
  await addAffectsVersions(issueKey, ids);
  const decision = await loadDecision(issueKey, report.fix.commit);
  const total = matched.length + toCreate.length;
  decision.versionsApplied = {
    names: [...matched.map((m) => m.version.name), ...created],
    commit,
    total,
    by: ctx.accountId ?? 'unknown',
    at: new Date().toISOString(),
  };
  await kvs.set(decisionKey(issueKey), decision);
  return {
    decision,
    applied: decision.versionsApplied.names.length,
    total,
    created,
    failed,
    notAttempted: toCreate.length - attempted.length,
  };
});

resolver.define('createBackportTask', async ({ payload, context }) => {
  const ctx = context as ResolverContext;
  const issueKey = panelIssueKey(ctx);
  if (!(await canEditIssue(issueKey))) throw new Error('You need permission to edit and link this issue.');
  const report = await kvs.get<OriginReport>(reportKey(issueKey));
  if (!report) throw new Error('No Origin report for this issue.');
  const p = payload as { commit?: string; branch?: string };
  const commit = String(p.commit ?? '');
  const branch = String(p.branch ?? '');
  const exposure = exposureOf(report, commit);
  if (!exposure || !exposure.missingFixBranches.includes(branch)) {
    throw new Error(`${branch || 'That branch'} is not missing the fix for the selected cause.`);
  }
  const issue = await getIssue('user', issueKey);
  if (!issue) throw new Error('Issue not found.');

  // Never create a second task for the same branch: check the stored record, then Jira itself.
  const decision = await loadDecision(issueKey, report.fix.commit);
  const recorded = (await visibleBackportTasks(decision, [branch]))[branch];
  const existing = recorded ?? (await existingBackportTask(issueKey, issue.fields.project.key, branch));
  if (existing) {
    decision.backportTasks = { ...decision.backportTasks, [branch]: decision.backportTasks?.[branch] ?? { key: existing, by: 'found', at: new Date().toISOString() } };
    await kvs.set(decisionKey(issueKey), decision);
    return { key: existing, existed: true };
  }

  const project = await getProject(issue.fields.project.key);
  const type = project ? chooseTaskType(project.issueTypes) : null;
  if (!project || !type) throw new Error('This project has no issue type Origin can use for a backport task.');
  const view = backportFor(report, branch);
  const key = await createIssue(
    project.id,
    type.id,
    backportSummary(issueKey, branch),
    backportDescription({ bugKey: issueKey, view, repository: report.repository.name, fix: report.fix }),
  );
  let linked = false;
  try {
    const relates = chooseRelatesType(await linkTypes());
    if (relates) {
      await createLink(relates.name, key, issueKey);
      linked = true;
    }
  } catch {
    // The task exists either way; the comment below names it.
  }
  await addComment(
    issueKey,
    adf([[{ text: `Origin: backport task ${key} created for ${branch}${linked ? ' and linked to this bug' : ''}. ` }, { text: backportStatusText(view) }]]),
  );
  decision.backportTasks = { ...decision.backportTasks, [branch]: { key, by: ctx.accountId ?? 'unknown', at: new Date().toISOString() } };
  await kvs.set(decisionKey(issueKey), decision);
  return { key, existed: false, linked };
});

resolver.define('getAdmin', async ({ context }) => {
  await requireAdmin(context as ResolverContext);
  const hasSecret = Boolean(await kvs.getSecret<string>(SECRET_KEY));
  return { hasSecret, url: await webTrigger.getUrl('origin-ingest'), demoCount: DEMO_REPORTS.length };
});

resolver.define('rotateSecret', async ({ context }) => {
  await requireAdmin(context as ResolverContext);
  const secret = randomBytes(32).toString('hex');
  await kvs.setSecret(SECRET_KEY, secret);
  return { secret };
});

/** "KEY-1: title", without repeating the key when the commit title already starts with it. */
function withKey(key: string, title: string): string {
  // Commit titles often already name the key near the start ("LANG-1: ...", "[LANG-1] ...", "fix LANG-1 ...").
  return title.slice(0, 20).toUpperCase().includes(key.toUpperCase()) ? title : `${key}: ${title}`;
}

interface DemoProgress {
  /** Original issue key (e.g. LANG-1052) -> demo issue key created in this project. */
  mapping: Record<string, string>;
  /** Index in DEMO_REPORTS -> demo bug key. */
  bugs: Record<number, string>;
  /** Index in DEMO_REPORTS -> report stored. */
  stored?: Record<number, boolean>;
  done?: boolean;
  /** Which bundled demo data the stored reports came from. */
  dataVersion?: string;
}

/** A short fingerprint of the bundled demo traces, so a new app version can refresh old demo reports. */
const DEMO_VERSION = createHash('sha256').update(JSON.stringify(DEMO_REPORTS)).digest('hex').slice(0, 16);

resolver.define('loadDemo', async ({ payload, context }) => {
  await requireAdmin(context as ResolverContext);
  const projectKey = String((payload as { projectKey?: string }).projectKey ?? '').trim().toUpperCase();
  const fresh = Boolean((payload as { fresh?: boolean }).fresh);
  const project = await getProject(projectKey);
  if (!project) throw new Error(`Project ${projectKey} not found, or you cannot see it.`);
  const types = project.issueTypes.filter((t) => !t.subtask);
  const bugType = types.find((t) => /^bug$/i.test(t.name)) ?? types[0];
  const taskType = types.find((t) => /^(task|story)$/i.test(t.name)) ?? types[0];
  if (!bugType || !taskType) throw new Error('The project has no usable issue types.');

  // Each call does at most one Jira bulk request (or one batch of storage writes) and saves its
  // progress, so it stays well inside Forge's time limit. The page calls again until done.
  const progressKey = `demo-progress:${project.id}`;
  let progress: DemoProgress = (await kvs.get<DemoProgress>(progressKey)) ?? { mapping: {}, bugs: {} };
  // A finished load made from older bundled traces is refreshed in place: same issues, new reports.
  if (progress.done && progress.dataVersion !== DEMO_VERSION) {
    progress.stored = {};
    progress.done = false;
  } else if (fresh && progress.done) {
    // Only a click that starts a new load, after an earlier load of the current data finished, begins a new set.
    progress = { mapping: {}, bugs: {} };
  }
  const status = async (step: string) => {
    const stored = Object.keys(progress.stored ?? {}).length;
    // Two good places to start: the ZooKeeper bug with an open branch, and the commons-lang bug for "Not this one".
    const featured = FEATURED_DEMO.flatMap((f) => {
      const index = DEMO_REPORTS.findIndex((r) => r.fix.title.includes(f.original));
      const key = index >= 0 ? progress.bugs[index] : undefined;
      return key ? [{ key, label: f.label }] : [];
    });
    return { total: DEMO_REPORTS.length, stored, done: Boolean(progress.done), step, bugs: Object.values(progress.bugs), featured };
  };
  if (progress.done) return status('done');

  // Step 1: the tickets that introduced the bugs.
  const originals: { key: string; title: string; commit: string; url?: string; repo: string }[] = [];
  for (const demo of DEMO_REPORTS) {
    for (const c of demo.candidates) {
      for (const key of c.issueKeys) {
        if (!progress.mapping[key] && !originals.some((o) => o.key === key)) {
          originals.push({ key, title: c.title, commit: c.commit, url: c.url, repo: demo.repository.name });
        }
      }
    }
  }
  if (originals.length > 0) {
    const chunk = originals.slice(0, 50);
    const keys = await createIssuesBulk(
      chunk.map((o) => ({
        projectId: project.id,
        issueTypeId: taskType.id,
        summary: `[Origin demo] ${withKey(o.key, o.title)}`.slice(0, 250),
        description: adf([
          `Demo stand-in for ${o.key} in the public ${o.repo} repository.`,
          [{ text: 'Commit: ' }, { text: o.commit, href: o.url, code: true }],
        ]),
      })),
    );
    chunk.forEach((o, j) => (progress.mapping[o.key] = keys[j]!));
    await kvs.set(progressKey, progress);
    return status('origin tickets');
  }

  // Step 2: the bugs.
  const pending = DEMO_REPORTS.map((demo, index) => ({ demo, index })).filter(({ index }) => !progress.bugs[index]);
  if (pending.length > 0) {
    const chunk = pending.slice(0, 50);
    const keys = await createIssuesBulk(
      chunk.map(({ demo }) => {
        const sourceBug = demo.fix.issueKey ?? 'unknown';
        return {
          projectId: project.id,
          issueTypeId: bugType.id,
          summary: `[Origin demo] ${withKey(sourceBug, demo.fix.title)}`.slice(0, 250),
          description: adf([
            `Demo bug from the public ${demo.repository.name} repository (originally ${sourceBug}).`,
            [{ text: 'Fix commit: ' }, { text: demo.fix.commit, href: demo.fix.url, code: true }],
            'Open the Origin panel on this issue to see which change introduced it.',
          ]),
        };
      }),
    );
    chunk.forEach(({ index }, j) => (progress.bugs[index] = keys[j]!));
    await kvs.set(progressKey, progress);
    return status('bugs');
  }

  // Step 3: the reports, remapped to the demo issue keys.
  progress.stored = progress.stored ?? {};
  for (const [indexText, bugKey] of Object.entries(progress.bugs)) {
    if (progress.stored[Number(indexText)]) continue;
    const demo = DEMO_REPORTS[Number(indexText)]!;
    const remapped: OriginReport = {
      ...demo,
      fix: { ...demo.fix, issueKey: bugKey },
      candidates: demo.candidates.map((c) => ({ ...c, issueKeys: c.issueKeys.map((k) => progress.mapping[k] ?? k) })),
    };
    await kvs.set(reportKey(bugKey), trimReport(remapped));
    progress.stored[Number(indexText)] = true;
  }
  progress.done = true;
  progress.dataVersion = DEMO_VERSION;
  await kvs.set(progressKey, progress);
  return status('done');
});

export const resolverHandler = resolver.getDefinitions();
export { resolverHandler as resolver };

// ---------------------------------------------------------------------------
// Rovo action, also exposed to MCP clients through rovo:mcp.
// ---------------------------------------------------------------------------

export async function lookup(payload: { issueKey?: string }) {
  const issueKey = String(payload?.issueKey ?? '').trim().toUpperCase();
  if (!isIssueKey(issueKey)) return `"${issueKey}" is not a Jira issue key.`;
  // Answer only about issues the asking user can see.
  const issue = await getIssue('user', issueKey);
  if (!issue) return `Issue ${issueKey} was not found or you do not have access to it.`;
  const report = await kvs.get<OriginReport>(reportKey(issueKey));
  if (!report) return `Origin has no trace for ${issueKey} yet. It is created when the fix is merged and the runner reports it.`;
  const decision = await loadDecision(issueKey, report.fix.commit);
  const candidates = report.candidates.filter((c) => !decision.rejected.includes(c.commit)).slice(0, 3);
  // Name only the linked tickets this user can also see.
  const visible = new Set<string>();
  for (const key of new Set(candidates.flatMap((c) => c.issueKeys))) {
    if (await getIssue('user', key)) visible.add(key);
  }
  return JSON.stringify({
    issueKey,
    note: 'Suggestions from repository history, for a person to confirm. Releases and branches are worked out per candidate.',
    fix: { commit: report.fix.commit, title: report.fix.title },
    confirmedCause: decision.confirmed?.commit ?? null,
    candidates: candidates.map((c) => {
      const exposure = exposureOf(report, c.commit);
      return {
        commit: c.commit,
        title: c.title,
        author: c.author,
        date: c.date,
        evidenceStrength: c.confidence,
        shareOfTracedLines: c.share,
        issueKeys: c.issueKeys.filter((k) => visible.has(k)),
        evidence: c.evidence.slice(0, 5),
        affectsVersions: exposure?.affectsVersions ?? null,
        branchesMissingTheFix: exposure?.missingFixBranches ?? null,
      };
    }),
  });
}

// ---------------------------------------------------------------------------
// Second read-only tool: bugs in a project whose fix may still be missing from
// a maintained branch. Also exposed through rovo:mcp. Only issues the asking
// user can open are returned.
// ---------------------------------------------------------------------------

const MAX_REPORTS_SCANNED = 200;
const MAX_RESULTS = 25;

export async function openExposure(payload: { projectKey?: string }) {
  const projectKey = String(payload?.projectKey ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(projectKey)) return `"${projectKey}" is not a Jira project key.`;
  const found: { issueKey: string; report: OriginReport }[] = [];
  let cursor: string | undefined;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith(`report:${projectKey}-`)).limit(50);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany<OriginReport>();
    for (const r of page.results) found.push({ issueKey: r.key.slice('report:'.length), report: r.value });
    cursor = page.nextCursor;
  } while (cursor && found.length < MAX_REPORTS_SCANNED);

  const exposed: {
    issueKey: string;
    summary: string;
    causeStatus: 'confirmed' | 'suggested';
    cause: { commit: string; title: string };
    affectedReleases: number;
    branchesMissingTheFix: string[];
  }[] = [];
  for (const { issueKey, report } of found) {
    if (!isIssueKey(issueKey)) continue;
    const decision = await loadDecision(issueKey, report.fix.commit);
    const lead =
      (decision.confirmed && report.candidates.find((c) => c.commit === decision.confirmed!.commit)) ||
      report.candidates.find((c) => !decision.rejected.includes(c.commit));
    if (!lead) continue;
    const exposure = exposureOf(report, lead.commit);
    if (!exposure || exposure.missingFixBranches.length === 0) continue;
    const issue = await getIssue('user', issueKey);
    if (!issue) continue;
    exposed.push({
      issueKey,
      summary: issue.fields.summary,
      causeStatus: decision.confirmed ? 'confirmed' : 'suggested',
      cause: { commit: lead.commit, title: lead.title },
      affectedReleases: exposure.affectsVersions.length,
      branchesMissingTheFix: exposure.missingFixBranches,
    });
  }
  exposed.sort(
    (a, b) => b.branchesMissingTheFix.length - a.branchesMissingTheFix.length || b.affectedReleases - a.affectedReleases,
  );
  return JSON.stringify({
    projectKey,
    note: 'Bugs whose suspected cause is still on a maintained branch without the fix (or a backport of it). Suggestions from repository history, for a person to review. Whether to backport is the team\'s decision.',
    tracedBugsChecked: found.length,
    bugsWithOpenExposure: exposed.length,
    bugs: exposed.slice(0, MAX_RESULTS),
  });
}

// ---------------------------------------------------------------------------
// Third read-only tool: a backport plan per branch still missing the fix, for
// a person or a coding agent. Also exposed through rovo:mcp. It never writes:
// the agent applies the commands on a local branch and a person reviews.
// ---------------------------------------------------------------------------

export async function backportPlan(payload: { issueKey?: string; branch?: string }) {
  const issueKey = String(payload?.issueKey ?? '').trim().toUpperCase();
  if (!isIssueKey(issueKey)) return `"${issueKey}" is not a Jira issue key.`;
  const wanted = String(payload?.branch ?? '').trim();
  const issue = await getIssue('user', issueKey);
  if (!issue) return `Issue ${issueKey} was not found or you do not have access to it.`;
  const report = await kvs.get<OriginReport>(reportKey(issueKey));
  if (!report) return `Origin has no trace for ${issueKey} yet. It is created when the fix is merged and the runner reports it.`;
  const decision = await loadDecision(issueKey, report.fix.commit);
  const lead =
    (decision.confirmed && report.candidates.find((c) => c.commit === decision.confirmed!.commit)) ||
    report.candidates.find((c) => !decision.rejected.includes(c.commit));
  if (!lead) return `Origin has no remaining suspected cause for ${issueKey}, so it cannot tell which branches still need the fix.`;
  const exposure = exposureOf(report, lead.commit);
  if (!exposure) return `Releases and branches were not worked out for the current suspected cause of ${issueKey}.`;
  let branches = exposure.missingFixBranches;
  if (wanted) {
    if (!branches.includes(wanted)) {
      return JSON.stringify({ issueKey, branch: wanted, missingTheFix: false, note: `Origin does not list ${wanted} as missing the fix. Branches missing it: ${branches.join(', ') || 'none'}.` });
    }
    branches = [wanted];
  }
  const tasks = await visibleBackportTasks(decision, branches);
  return JSON.stringify({
    issueKey,
    note: 'A plan, not a change: Origin writes nothing. Apply it on a local branch, build and run the tests; a person reviews and merges. The cause is a lead from repository history for a person to confirm.',
    repository: report.repository.name,
    fix: { commit: report.fix.commit, title: report.fix.title, url: report.fix.url ?? null },
    cause: { commit: lead.commit, title: lead.title, status: decision.confirmed ? 'confirmed' : 'suggested' },
    branches: branches.map((b) => {
      const view = backportFor(report, b);
      return {
        branch: b,
        applies: view.applies,
        conflictedFiles: view.conflictedFiles,
        summary: backportStatusText(view),
        commands: backportCommands(issueKey, report.fix.commit, b, report.fix.merge === true),
        backportTask: tasks[b] ?? null,
      };
    }),
    nextStep:
      'applies "clean": apply the commands on a local branch, build and run the tests, then ask a person to review. applies "conflict": hand the branch to a person with the listed files. applies "unknown": try the commands on a local branch and stop at the first conflict.',
  });
}
