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

export async function ingest(request: WebTriggerRequest): Promise<WebTriggerResponse> {
  if (request.method !== 'POST') return json(405, { error: 'POST only' });
  const secret = process.env.ORIGIN_HMAC_SECRET;
  if (!secret) return json(503, { error: 'receiver is not configured' });

  const body = request.body ?? '';
  const check = verify({
    secret,
    timestamp: header(request, TIMESTAMP_HEADER),
    signature: header(request, SIGNATURE_HEADER),
    body,
    nowMs: Date.now(),
  });
  if (!check.ok) return json(401, { error: 'signature rejected', reason: check.reason });

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return json(400, { error: 'body is not JSON' });
  }
  if (!isFixReport(parsed)) return json(422, { error: 'unexpected payload shape' });

  return json(200, await storeReport(parsed, 'web-trigger'));
}
