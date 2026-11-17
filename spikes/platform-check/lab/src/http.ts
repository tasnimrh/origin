import { timingSafeEqual } from 'crypto';
import type { WebTriggerRequest, WebTriggerResponse } from '@forge/api';

/** Web trigger header names are not guaranteed to be lower-cased. */
export function header(request: WebTriggerRequest, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, values] of Object.entries(request.headers ?? {})) {
    if (key.toLowerCase() === wanted) return values[0];
  }
  return undefined;
}

export function query(request: WebTriggerRequest, name: string): string | undefined {
  return request.queryParameters?.[name]?.[0];
}

export function json(statusCode: number, body: unknown): WebTriggerResponse {
  return {
    statusCode,
    headers: { 'Content-Type': ['application/json'] },
    body: JSON.stringify(body),
  };
}

/**
 * The lab web trigger can create repositories and tables, so the URL alone is
 * not enough to use it. Fails closed when no key is configured.
 */
export function labKeyOk(request: WebTriggerRequest): boolean {
  const expected = process.env.LAB_KEY;
  const received = header(request, 'x-origin-lab-key');
  if (!expected || !received) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}
