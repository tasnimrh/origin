import { getAppContext } from '@forge/api';
import { Queue } from '@forge/events';
import kvs from '@forge/kvs';
import { describeError, round, sleep, timed } from './measure';

export const CHAIN_QUEUE = 'origin-chain';
export const LAB_QUEUE = 'origin-lab';
export const PROBE_QUEUE = 'origin-probe';
/** Same consumer code as CHAIN_QUEUE, but its function declares no timeoutSeconds. */
export const SHORT_QUEUE = 'origin-short';

export interface ChainBody extends Record<string, unknown> {
  kind: 'chain' | 'noop';
  runId: string;
  hop: number;
  hops: number;
  pushedAt: number;
  pad: string;
  /** Set on size-probe events so the consumer can confirm they were delivered. */
  probe?: string;
}

export interface ChainHop {
  hop: number;
  receivedAt: string;
  /** Time between push() returning in the previous hop and this hop starting. */
  queueLatencyMs: number;
  remainingMsAtStart: number | null;
  eventKeys: string[];
  bodyBytes: number;
  retryCount: number | null;
  nextPushMs: number | null;
  error?: ReturnType<typeof describeError>;
}

export interface ChainEvidence {
  schema: 'origin.spike.chain/1';
  runId: string;
  hopsRequested: number;
  padKb: number;
  startedAt: string;
  finished: boolean;
  hops: ChainHop[];
}

const chainKey = (runId: string): string => `chain:${runId}`;

function remainingMs(): number | null {
  try {
    return getAppContext().invocationRemainingTimeInMillis();
  } catch {
    return null;
  }
}

export async function startChain(args: { runId: string; hops: number; padKb: number }): Promise<{ jobId: string; pushMs: number }> {
  const evidence: ChainEvidence = {
    schema: 'origin.spike.chain/1',
    runId: args.runId,
    hopsRequested: args.hops,
    padKb: args.padKb,
    startedAt: new Date().toISOString(),
    finished: false,
    hops: [],
  };
  await kvs.set(chainKey(args.runId), evidence);
  const body: ChainBody = {
    kind: 'chain',
    runId: args.runId,
    hop: 1,
    hops: args.hops,
    pushedAt: Date.now(),
    pad: 'x'.repeat(args.padKb * 1024),
  };
  const { ms, value } = await timed(() => new Queue({ key: CHAIN_QUEUE }).push({ body }));
  return { jobId: value.jobId, pushMs: ms };
}

/** Consumer for CHAIN_QUEUE: records the hop, then pushes the next one. */
export async function chainConsumer(event: Record<string, unknown>): Promise<void> {
  const startedAt = Date.now();
  const body = (event.body ?? event) as Partial<ChainBody>;
  if (body.kind === 'noop' && body.probe) {
    // One key per probe: deliveries are concurrent, so a shared list would lose writes.
    await kvs.set(receivedKey(body.probe), {
      probe: body.probe,
      bodyBytes: Buffer.byteLength(JSON.stringify(body)),
      receivedAt: new Date(startedAt).toISOString(),
      remainingMsAtStart: remainingMs(),
    });
    return;
  }
  if (body.kind !== 'chain' || !body.runId || !body.hop || !body.hops) return;

  const retry = event.retryContext as { retryCount?: number } | undefined;
  const hop: ChainHop = {
    hop: body.hop,
    receivedAt: new Date(startedAt).toISOString(),
    queueLatencyMs: startedAt - (body.pushedAt ?? startedAt),
    remainingMsAtStart: remainingMs(),
    eventKeys: Object.keys(event).sort(),
    bodyBytes: Buffer.byteLength(JSON.stringify(body)),
    retryCount: retry?.retryCount ?? null,
    nextPushMs: null,
  };

  const last = body.hop >= body.hops;
  if (!last) {
    try {
      const next: ChainBody = {
        kind: 'chain',
        runId: body.runId,
        hop: body.hop + 1,
        hops: body.hops,
        pushedAt: Date.now(),
        pad: body.pad ?? '',
      };
      const { ms } = await timed(() => new Queue({ key: CHAIN_QUEUE }).push({ body: next }));
      hop.nextPushMs = ms;
    } catch (error) {
      hop.error = describeError(error);
    }
  }

  const key = chainKey(body.runId);
  const evidence = await kvs.get<ChainEvidence>(key);
  if (!evidence) return;
  evidence.hops.push(hop);
  evidence.finished = last || Boolean(hop.error);
  await kvs.set(key, evidence);
}

const receivedKey = (probe: string): string => `result:limits-recv:${probe}`;

interface SizeAttempt {
  queue: 'short' | 'long';
  targetKb: number;
  serializedBytes: number;
  probe: string;
  pushed: boolean;
  ms: number;
  error?: ReturnType<typeof describeError>;
  /** Filled in by collectPushLimits once consumers have had time to run. */
  delivered?: boolean;
  consumerRemainingMs?: number | null;
}

export interface PushLimitEvidence {
  schema: 'origin.spike.push-limits/2';
  ranAt: string;
  runId: string;
  /** `short` consumers use the default timeout; `long` ones declare timeoutSeconds: 900. */
  payload: SizeAttempt[];
  eventsPerPush: Array<{ events: number; ok: boolean; ms: number; error?: ReturnType<typeof describeError> }>;
  delay: Array<{ delayInSeconds: number; ok: boolean; error?: ReturnType<typeof describeError> }>;
  collectedAt?: string;
}

const SIZES_KB = [50, 99, 100, 101, 150, 199, 200, 201, 256];

/** Finds where push() starts refusing: payload size, events per push, delay. */
export async function probePushLimits(runId: string): Promise<PushLimitEvidence> {
  const evidence: PushLimitEvidence = {
    schema: 'origin.spike.push-limits/2',
    ranAt: new Date().toISOString(),
    runId,
    payload: [],
    eventsPerPush: [],
    delay: [],
  };
  const noop = (pad: string, probe?: string): { body: ChainBody } => ({
    body: { kind: 'noop', runId, hop: 0, hops: 0, pushedAt: 0, pad, ...(probe ? { probe } : {}) },
  });

  for (const [name, key] of [
    ['short', SHORT_QUEUE],
    ['long', CHAIN_QUEUE],
  ] as const) {
    const queue = new Queue({ key });
    for (const targetKb of SIZES_KB) {
      const probe = `${runId}-${name}-${targetKb}`;
      const overhead = Buffer.byteLength(JSON.stringify([noop('', probe)]));
      const event = noop('x'.repeat(Math.max(0, targetKb * 1024 - overhead)), probe);
      const serializedBytes = Buffer.byteLength(JSON.stringify([event]));
      const start = performance.now();
      try {
        await queue.push(event);
        evidence.payload.push({ queue: name, targetKb, serializedBytes, probe, pushed: true, ms: round(performance.now() - start) });
      } catch (error) {
        evidence.payload.push({
          queue: name,
          targetKb,
          serializedBytes,
          probe,
          pushed: false,
          ms: round(performance.now() - start),
          error: describeError(error),
        });
      }
    }
  }

  const short = new Queue({ key: SHORT_QUEUE });
  for (const events of [50, 51]) {
    const start = performance.now();
    try {
      await short.push(Array.from({ length: events }, () => noop('')));
      evidence.eventsPerPush.push({ events, ok: true, ms: round(performance.now() - start) });
    } catch (error) {
      evidence.eventsPerPush.push({ events, ok: false, ms: round(performance.now() - start), error: describeError(error) });
    }
  }

  for (const delayInSeconds of [900, 901]) {
    try {
      await short.push({ ...noop(''), delayInSeconds });
      evidence.delay.push({ delayInSeconds, ok: true });
    } catch (error) {
      evidence.delay.push({ delayInSeconds, ok: false, error: describeError(error) });
    }
  }
  return evidence;
}

/** Second half of the probe: which of the accepted events actually reached a consumer? */
export async function collectPushLimits(evidence: PushLimitEvidence): Promise<PushLimitEvidence> {
  const payload: SizeAttempt[] = [];
  for (const attempt of evidence.payload) {
    const received = await kvs.get<{ remainingMsAtStart: number | null }>(receivedKey(attempt.probe));
    payload.push({
      ...attempt,
      delivered: Boolean(received),
      consumerRemainingMs: received?.remainingMsAtStart ?? null,
    });
  }
  return { ...evidence, payload, collectedAt: new Date().toISOString() };
}

export interface LongJobEvidence {
  schema: 'origin.spike.long-job/1';
  runId: string;
  requestedSeconds: number;
  startedAt: string;
  remainingMsAtStart: number | null;
  heartbeats: number;
  elapsedMs: number;
  remainingMsAtEnd: number | null;
  finished: boolean;
}

/** Stays alive for the requested time to show how long a consumer may run. */
export async function runLongJob(runId: string, seconds: number): Promise<void> {
  const started = Date.now();
  const key = `result:long:${runId}`;
  const evidence: LongJobEvidence = {
    schema: 'origin.spike.long-job/1',
    runId,
    requestedSeconds: seconds,
    startedAt: new Date(started).toISOString(),
    remainingMsAtStart: remainingMs(),
    heartbeats: 0,
    elapsedMs: 0,
    remainingMsAtEnd: null,
    finished: false,
  };
  await kvs.set(key, evidence);
  let lastBeat = started;
  while (Date.now() - started < seconds * 1000) {
    await sleep(1000);
    if (Date.now() - lastBeat >= 30_000) {
      lastBeat = Date.now();
      evidence.heartbeats += 1;
      evidence.elapsedMs = Date.now() - started;
      evidence.remainingMsAtEnd = remainingMs();
      await kvs.set(key, evidence);
    }
  }
  evidence.elapsedMs = Date.now() - started;
  evidence.remainingMsAtEnd = remainingMs();
  evidence.finished = true;
  await kvs.set(key, evidence);
}
