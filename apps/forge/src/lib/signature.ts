// Mirrors packages/core/src/signature.ts (see test/parity.test.ts).
import { createHmac, timingSafeEqual } from 'crypto';

export const SIGNATURE_HEADER = 'x-origin-signature';
export const TIMESTAMP_HEADER = 'x-origin-timestamp';
export const MAX_SKEW_MS = 5 * 60 * 1000;

export function sign(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export type VerifyResult = { ok: true } | { ok: false; reason: 'missing-header' | 'bad-timestamp' | 'stale' | 'mismatch' };

export function verify(args: {
  secret: string;
  timestamp: string | undefined;
  signature: string | undefined;
  body: string;
  nowMs: number;
}): VerifyResult {
  const { secret, timestamp, signature, body, nowMs } = args;
  if (!timestamp || !signature) return { ok: false, reason: 'missing-header' };
  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt)) return { ok: false, reason: 'bad-timestamp' };
  if (Math.abs(nowMs - sentAt) > MAX_SKEW_MS) return { ok: false, reason: 'stale' };
  const expected = Buffer.from(sign(secret, timestamp, body));
  const received = Buffer.from(signature);
  if (expected.length !== received.length) return { ok: false, reason: 'mismatch' };
  return timingSafeEqual(expected, received) ? { ok: true } : { ok: false, reason: 'mismatch' };
}

/** Web trigger header names arrive with arbitrary case and as arrays. */
export function header(headers: Record<string, string[] | string | undefined>, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}
