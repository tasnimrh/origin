import api, { route } from '@forge/api';
import type { WebTriggerRequest, WebTriggerResponse } from '@forge/api';
import kvs from '@forge/kvs';
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  sign,
  verify,
  type FixReport,
  type IngestAck,
} from '@origin-spike/shared';
import { header, json } from './http';
import { describeError, round } from './measure';

// ---------------------------------------------------------------------------
// Sender: runs in the app that saw the pull request.
// ---------------------------------------------------------------------------

export interface BridgeAttempt {
  name: 'valid' | 'replay' | 'tampered' | 'stale' | 'unsigned';
  expectStatus: number;
  status: number | null;
  ms: number;
  response: unknown;
  asExpected: boolean;
  error?: ReturnType<typeof describeError>;
}

export interface BridgeEvidence {
  schema: 'origin.spike.bridge/1';
  ranAt: string;
  configured: boolean;
  deliveryId: string | null;
  attempts: BridgeAttempt[];
}

async function post(
  url: string,
  body: string,
  headers: Record<string, string>,
): Promise<{ status: number | null; ms: number; response: unknown; error?: ReturnType<typeof describeError> }> {
  const start = performance.now();
  try {
    const response = await api.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });
    const text = await response.text();
    let parsed: unknown = text.slice(0, 400);
    try {
      parsed = JSON.parse(text);
    } catch {
      // keep the raw text
    }
    return { status: response.status, ms: round(performance.now() - start), response: parsed };
  } catch (error) {
    return { status: null, ms: round(performance.now() - start), response: null, error: describeError(error) };
  }
}

/** Sends one good delivery and four that must be refused or deduplicated. */
export async function deliverReport(report: FixReport): Promise<BridgeEvidence> {
  const url = process.env.JIRA_INGEST_URL;
  const secret = process.env.ORIGIN_HMAC_SECRET;
  const evidence: BridgeEvidence = {
    schema: 'origin.spike.bridge/1',
    ranAt: new Date().toISOString(),
    configured: Boolean(url && secret),
    deliveryId: report.deliveryId,
    attempts: [],
  };
  if (!url || !secret) return evidence;

  const body = JSON.stringify(report);
  const now = String(Date.now());
  const signed = { [TIMESTAMP_HEADER]: now, [SIGNATURE_HEADER]: sign(secret, now, body) };
  const record = (name: BridgeAttempt['name'], expectStatus: number, result: Awaited<ReturnType<typeof post>>): void => {
    evidence.attempts.push({ name, expectStatus, ...result, asExpected: result.status === expectStatus });
  };

  record('valid', 200, await post(url, body, signed));
  record('replay', 200, await post(url, body, signed));
  record('tampered', 401, await post(url, body.replace(report.deliveryId, `${report.deliveryId}-x`), signed));
  const old = String(Date.now() - 10 * 60 * 1000);
  record('stale', 401, await post(url, body, { [TIMESTAMP_HEADER]: old, [SIGNATURE_HEADER]: sign(secret, old, body) }));
  record('unsigned', 401, await post(url, body, {}));
  return evidence;
}

// ---------------------------------------------------------------------------
// Receiver: web trigger in the app that can write to Jira.
// ---------------------------------------------------------------------------

export interface StoredReport {
  report: FixReport;
  receivedAt: string;
  via: 'web-trigger' | 'same-app';
}

export const reportKey = (issueKey: string | null): string => `report:${issueKey ?? 'unlinked'}`;

function isFixReport(value: unknown): value is FixReport {
  const report = value as Partial<FixReport> | null;
  return (
    !!report &&
    report.schema === 'origin.spike.fix-report/1' &&
    typeof report.deliveryId === 'string' &&
    typeof report.pullRequest?.id === 'number' &&
    Array.isArray(report.changedPaths)
  );
}

export async function issueVisible(issueKey: string | null): Promise<boolean | null> {
  if (!issueKey) return null;
  try {
    const response = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`);
    return response.ok;
  } catch {
    return null;
  }
}

export async function storeReport(report: FixReport, via: StoredReport['via']): Promise<IngestAck> {
  const receivedAt = new Date().toISOString();
  const deliveryKey = `delivery:${report.deliveryId}`;
  const seen = await kvs.get<string>(deliveryKey);
  if (!seen) {
    const stored: StoredReport = { report, receivedAt, via };
    await kvs.set(reportKey(report.issueKey), stored);
    await kvs.set('report:last', stored);
    await kvs.set(deliveryKey, receivedAt);
  }
  return {
    schema: 'origin.spike.ingest-ack/1',
    deliveryId: report.deliveryId,
    stored: !seen,
    duplicate: Boolean(seen),
    issueVisible: await issueVisible(report.issueKey),
    receivedAt,
  };
}

/** Outcome names double as the keys of the static web trigger outputs in the manifest. */
export type IngestOutcome =
  | 'accepted'
  | 'duplicate'
  | 'unauthorized'
  | 'bad-request'
  | 'unprocessable'
  | 'not-configured'
  | 'method-not-allowed';

const STATUS: Record<IngestOutcome, number> = {
  accepted: 200,
  duplicate: 200,
  unauthorized: 401,
  'bad-request': 400,
  unprocessable: 422,
  'not-configured': 503,
  'method-not-allowed': 405,
};

async function decide(request: WebTriggerRequest): Promise<{ outcome: IngestOutcome; detail: unknown }> {
  if (request.method !== 'POST') return { outcome: 'method-not-allowed', detail: null };
  const secret = process.env.ORIGIN_HMAC_SECRET;
  if (!secret) return { outcome: 'not-configured', detail: null };

  const body = request.body ?? '';
  const check = verify({
    secret,
    timestamp: header(request, TIMESTAMP_HEADER),
    signature: header(request, SIGNATURE_HEADER),
    body,
    nowMs: Date.now(),
  });
  if (!check.ok) return { outcome: 'unauthorized', detail: { reason: check.reason } };

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { outcome: 'bad-request', detail: null };
  }
  if (!isFixReport(parsed)) return { outcome: 'unprocessable', detail: null };

  const ack = await storeReport(parsed, 'web-trigger');
  return { outcome: ack.duplicate ? 'duplicate' : 'accepted', detail: ack };
}

/** Keeps the latest decision of each kind so the receiving side can be inspected. */
async function remember(outcome: IngestOutcome, detail: unknown): Promise<void> {
  await kvs
    .set(`result:ingest:${outcome}`, { schema: 'origin.spike.ingest/1', ranAt: new Date().toISOString(), outcome, status: STATUS[outcome], detail })
    .catch(() => undefined);
}

/** Dynamic web trigger: answers with the acknowledgement itself. */
export async function ingest(request: WebTriggerRequest): Promise<WebTriggerResponse> {
  const { outcome, detail } = await decide(request);
  await remember(outcome, detail);
  return json(STATUS[outcome], { status: outcome, detail });
}

/**
 * Static web trigger: may only pick one of the responses declared in the
 * manifest, which is what keeps the receiving app free of data egress.
 */
export async function ingestStatic(request: WebTriggerRequest): Promise<{ outputKey: IngestOutcome }> {
  const { outcome, detail } = await decide(request);
  await remember(outcome, detail);
  return { outputKey: outcome };
}
