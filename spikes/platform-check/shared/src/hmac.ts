import { createHmac, timingSafeEqual } from 'crypto';

export const SIGNATURE_HEADER = 'x-origin-signature';
export const TIMESTAMP_HEADER = 'x-origin-timestamp';
export const DEFAULT_MAX_SKEW_MS = 5 * 60 * 1000;

export type VerifyFailure = 'missing-header' | 'bad-timestamp' | 'stale' | 'mismatch';
export type VerifyResult = { ok: true } | { ok: false; reason: VerifyFailure };

/**
 * Signs `${timestamp}.${body}` so that a captured request cannot be replayed
 * with a fresh timestamp.
 */
export function sign(secret: string, timestamp: string, body: string): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `sha256=${mac}`;
}

export function verify(args: {
  secret: string;
  timestamp: string | undefined;
  body: string;
  signature: string | undefined;
  nowMs: number;
  maxSkewMs?: number;
}): VerifyResult {
  const { secret, timestamp, body, signature, nowMs } = args;
  const maxSkewMs = args.maxSkewMs ?? DEFAULT_MAX_SKEW_MS;

  if (!timestamp || !signature) return { ok: false, reason: 'missing-header' };

  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt)) return { ok: false, reason: 'bad-timestamp' };
  if (Math.abs(nowMs - sentAt) > maxSkewMs) return { ok: false, reason: 'stale' };

  const expected = Buffer.from(sign(secret, timestamp, body));
  const received = Buffer.from(signature);
  if (expected.length !== received.length) return { ok: false, reason: 'mismatch' };
  return timingSafeEqual(expected, received) ? { ok: true } : { ok: false, reason: 'mismatch' };
}
