import { randomUUID } from 'crypto';
import type { WebTriggerRequest, WebTriggerResponse } from '@forge/api';
import { Queue } from '@forge/events';
import kvs from '@forge/kvs';
import Resolver from '@forge/resolver';
import { findIssueKey, type FixReport } from '@origin-spike/shared';
import { burst, openFollowUpPullRequest, probePullRequest, seedRepository } from './bitbucket';
import { deliverReport, ingest, ingestStatic, reportKey, storeReport, type StoredReport } from './bridge';
import { installationIds, maskAri, snapshotContext } from './context';
import { probeCrossContext } from './crosscontext';
import { runFixtureExperiment, type FixtureSources } from './fixture';
import { json, labKeyOk, query } from './http';
import { runLlmExperiment } from './llm';
import { describeError, redact } from './measure';
import {
  CHAIN_QUEUE,
  LAB_QUEUE,
  PROBE_QUEUE,
  SHORT_QUEUE,
  chainConsumer,
  collectPushLimits,
  probePushLimits,
  runLongJob,
  startChain,
  type PushLimitEvidence,
} from './queue';
import { runSqlExperiment } from './sql';

export interface LabOptions {
  fixture?: FixtureSources;
}

type Loose = Record<string, unknown>;

const asRecord = (value: unknown): Loose => (value && typeof value === 'object' ? (value as Loose) : {});
const str = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value : undefined);
const installContextOf = (context: unknown): string | undefined => str(asRecord(context).installContext);

/** Evidence may be fetched back through the lab trigger, but only these keys. */
const READABLE = /^(result|chain|event|report):[A-Za-z0-9:._-]+$/;

/** Product the invocation came from, used to keep per-side results apart. */
function side(installContext: string | undefined): 'jira' | 'bitbucket' | 'unknown' {
  if (!installContext) return 'unknown';
  if (installContext.includes(':bitbucket:')) return 'bitbucket';
  if (installContext.includes(':jira:')) return 'jira';
  return 'unknown';
}

function workspaceFor(installContext: string | undefined, explicit?: string): string | null {
  if (explicit) return explicit;
  const fromContext = installContext ? /::workspace\/(.+)$/.exec(installContext)?.[1] : undefined;
  const id = fromContext ?? installationIds().workspaceId;
  if (!id) return null;
  return id.startsWith('{') ? id : `{${id}}`;
}

interface LabJob extends Loose {
  exp: string;
  runId: string;
  installContext: string | null;
  params: Record<string, string>;
}

export function createLab(options: LabOptions = {}) {
  /** Runs one experiment and returns the key its evidence was stored under. */
  async function runExperiment(job: LabJob): Promise<{ key: string; value: unknown }> {
    const installContext = job.installContext ?? undefined;
    const p = job.params;
    let key = `result:${job.exp}`;
    let value: unknown;
    try {
      switch (job.exp) {
        case 'sql':
          value = await runSqlExperiment();
          break;
        case 'llm':
          value = await runLlmExperiment(p.model, p.listOnly === '1');
          break;
        case 'fixture':
          value = runFixtureExperiment(options.fixture ?? {});
          break;
        case 'limits':
          value = await probePushLimits(job.runId);
          break;
        case 'limits-collect': {
          key = 'result:limits';
          const pushed = await kvs.get<PushLimitEvidence>(key);
          if (!pushed) throw new Error('run exp=limits first');
          value = await collectPushLimits(pushed);
          break;
        }
        case 'burst': {
          const workspace = workspaceFor(installContext, p.workspace);
          if (!workspace) throw new Error('no Bitbucket workspace in this invocation context');
          key = `result:burst:${p.inline === '1' ? 'webtrigger' : 'consumer'}`;
          value = await burst({ workspace, repo: p.repo ?? 'origin-spike-fixture', n: Number(p.n ?? '120') });
          break;
        }
        case 'xctx':
          key = `result:xctx:${side(installContext)}`;
          value = await probeCrossContext(installContext);
          break;
        case 'long':
          key = `result:long:${job.runId}`;
          await runLongJob(job.runId, Number(p.seconds ?? '60'));
          value = await kvs.get(key);
          break;
        case 'seed':
        case 'followup': {
          const workspace = workspaceFor(installContext, p.workspace);
          if (!workspace) throw new Error('no Bitbucket workspace in this invocation context');
          const input = {
            workspace,
            slug: p.slug ?? 'origin-spike-fixture',
            issueKey: p.issue ?? 'ORIGIN-1',
            merge: p.merge === '1',
          };
          value = job.exp === 'seed' ? await seedRepository(input) : await openFollowUpPullRequest(input);
          break;
        }
        case 'probe': {
          const workspace = workspaceFor(installContext, p.workspace);
          if (!workspace || !p.repo || !p.pr) throw new Error('probe needs repo and pr (and a workspace context)');
          value = await probePullRequest({ workspace, repo: p.repo, prId: Number(p.pr) });
          break;
        }
        default:
          throw new Error(`unknown experiment: ${job.exp}`);
      }
    } catch (error) {
      value = { schema: 'origin.spike.error/1', exp: job.exp, ranAt: new Date().toISOString(), error: describeError(error) };
    }
    if (job.exp !== 'long') await kvs.set(key, value);
    return { key, value };
  }

  /**
   * Lab web trigger. `?op=run&exp=<name>` queues an experiment, `&inline=1`
   * runs it inside the web trigger invocation instead, `?op=get&key=` reads
   * stored evidence back.
   */
  async function lab(request: WebTriggerRequest, context: unknown): Promise<WebTriggerResponse> {
    if (!labKeyOk(request)) return json(401, { error: 'lab key required' });
    const installContext = installContextOf(context);
    const op = query(request, 'op') ?? 'ping';
    try {
      if (op === 'ping') {
        return json(200, {
          ok: true,
          invokedFrom: installContext ? maskAri(installContext) : 'unknown',
          contextKeys: Object.keys(asRecord(context)).sort(),
          context: snapshotContext(),
        });
      }
      if (op === 'get') {
        const key = query(request, 'key') ?? '';
        if (!READABLE.test(key)) return json(400, { error: 'key not readable' });
        const value = await kvs.get(key);
        return json(value === undefined ? 404 : 200, { key, value: value ?? null });
      }
      if (op === 'chain') {
        const runId = randomUUID();
        const hops = Number(query(request, 'hops') ?? '3');
        const padKb = Number(query(request, 'padKb') ?? '0');
        const pushed = await startChain({ runId, hops, padKb });
        return json(202, { runId, key: `chain:${runId}`, ...pushed });
      }
      if (op === 'run') {
        const exp = query(request, 'exp') ?? '';
        const params: Record<string, string> = {};
        for (const [name, values] of Object.entries(request.queryParameters ?? {})) {
          if (values[0] !== undefined) params[name] = values[0];
        }
        const job: LabJob = { exp, runId: randomUUID(), installContext: installContext ?? null, params };
        if (query(request, 'inline') === '1') {
          const done = await runExperiment(job);
          return json(200, { runId: job.runId, key: done.key, value: done.value });
        }
        const pushed = await new Queue({ key: LAB_QUEUE }).push({ body: job });
        const key =
          exp === 'long'
            ? `result:long:${job.runId}`
            : exp === 'xctx'
              ? `result:xctx:${side(installContext)}`
              : exp === 'burst'
                ? 'result:burst:consumer'
                : exp === 'limits-collect'
                  ? 'result:limits'
                  : `result:${exp}`;
        return json(202, { runId: job.runId, key, jobId: pushed.jobId });
      }
      return json(400, { error: `unknown op: ${op}` });
    } catch (error) {
      return json(500, { error: describeError(error) });
    }
  }

  /** Consumer for LAB_QUEUE. */
  async function labConsumer(event: unknown, context: unknown): Promise<void> {
    const body = asRecord(asRecord(event).body ?? event) as Partial<LabJob>;
    if (!body.exp || !body.runId) return;
    await runExperiment({
      exp: body.exp,
      runId: body.runId,
      installContext: body.installContext ?? installContextOf(context) ?? null,
      params: body.params ?? {},
    });
  }

  /** Product trigger for avi:bitbucket:fulfilled:pullrequest. Does no work itself. */
  async function onPrFulfilled(event: unknown, context: unknown): Promise<void> {
    const receivedAt = new Date().toISOString();
    const payload = asRecord(event);
    const installContext = installContextOf(context);
    await kvs.set('event:last-pr', {
      receivedAt,
      invokedFrom: installContext ? maskAri(installContext) : 'unknown',
      contextKeys: Object.keys(asRecord(context)).sort(),
      event: redact(payload),
      runtime: snapshotContext(),
    });
    const workspace = str(asRecord(payload.workspace).uuid);
    const repo = str(asRecord(payload.repository).uuid);
    const prId = asRecord(payload.pullrequest).id;
    if (!workspace || !repo || typeof prId !== 'number') return;
    await new Queue({ key: PROBE_QUEUE }).push({
      body: { workspace, repo, prId, receivedAt, installContext: installContext ?? null },
    });
  }

  /** Consumer for PROBE_QUEUE: read the PR from Bitbucket, then hand the result to Jira. */
  async function probeConsumer(event: unknown, context: unknown): Promise<void> {
    const body = asRecord(asRecord(event).body ?? event);
    const workspace = str(body.workspace);
    const repo = str(body.repo);
    const prId = body.prId;
    if (!workspace || !repo || typeof prId !== 'number') return;
    const installContext = str(body.installContext) ?? installContextOf(context);

    try {
      const probe = await probePullRequest({ workspace, repo, prId });
      await kvs.set('result:probe', { ...probe, triggeredAt: str(body.receivedAt) ?? null });

      const crossContext = await probeCrossContext(installContext);
      await kvs.set(`result:xctx:${side(installContext)}`, crossContext);

      const base: Omit<FixReport, 'deliveryId'> = {
        schema: 'origin.spike.fix-report/1',
        issueKey: findIssueKey(probe.pullRequest.title, probe.pullRequest.sourceBranch),
        pullRequest: {
          id: prId,
          title: probe.pullRequest.title ?? '',
          mergeCommit: probe.pullRequest.mergeCommit,
          sourceBranch: probe.pullRequest.sourceBranch,
          destinationBranch: probe.pullRequest.destinationBranch,
        },
        changedPaths: probe.changedPaths,
        sentAt: new Date().toISOString(),
      };
      const delivery = `pr-${prId}-${probe.pullRequest.mergeCommit ?? 'unmerged'}`;

      // Path 1: the same app writes to its own storage (only useful if storage
      // is shared with the Jira side of a single cross-context app).
      const direct = await storeReport({ ...base, deliveryId: `${delivery}-direct` }, 'same-app');
      await kvs.set('result:direct', { schema: 'origin.spike.direct/1', ranAt: new Date().toISOString(), ack: direct });

      // Path 2: signed POST to the Jira app's web trigger.
      const bridge = await deliverReport({ ...base, deliveryId: delivery });
      await kvs.set('result:bridge', bridge);
    } catch (error) {
      await kvs.set('result:probe-error', {
        schema: 'origin.spike.error/1',
        exp: 'probe',
        ranAt: new Date().toISOString(),
        error: describeError(error),
      });
    }
  }

  /** Backs the Jira issue panel. */
  const resolver = new Resolver();
  resolver.define('getReport', async ({ context }) => {
    const ctx = asRecord(context);
    const issueKey = str(asRecord(asRecord(ctx.extension).issue).key) ?? null;
    const stored = (await kvs.get<StoredReport>(reportKey(issueKey))) ?? null;
    const last = (await kvs.get<StoredReport>('report:last')) ?? null;
    return { issueKey, stored, lastReceived: last ? { issueKey: last.report.issueKey, receivedAt: last.receivedAt, via: last.via } : null };
  });

  /** Action exposed as an MCP tool: what did Origin receive for this issue? */
  async function mcpLookup(payload: unknown): Promise<Loose> {
    const issueKey = findIssueKey(str(asRecord(payload).issueKey));
    if (!issueKey) return { found: false, reason: 'issueKey must look like ABC-123' };
    const stored = await kvs.get<StoredReport>(reportKey(issueKey));
    if (!stored) return { found: false, issueKey };
    return {
      found: true,
      issueKey,
      pullRequest: stored.report.pullRequest,
      changedPaths: stored.report.changedPaths,
      receivedAt: stored.receivedAt,
    };
  }

  return {
    lab,
    labConsumer,
    chainConsumer,
    onPrFulfilled,
    probeConsumer,
    ingest,
    ingestStatic,
    mcpLookup,
    resolver: resolver.getDefinitions(),
  };
}

export { CHAIN_QUEUE, LAB_QUEUE, PROBE_QUEUE, SHORT_QUEUE };
