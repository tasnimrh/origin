export interface Timed<T> {
  ms: number;
  value: T;
}

export const round = (n: number, places = 1): number => {
  const f = 10 ** places;
  return Math.round(n * f) / f;
};

export async function timed<T>(fn: () => Promise<T>): Promise<Timed<T>> {
  const start = performance.now();
  const value = await fn();
  return { ms: round(performance.now() - start), value };
}

export interface Summary {
  n: number;
  minMs: number;
  medianMs: number;
  maxMs: number;
}

export function summarize(samples: number[]): Summary {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return { n: 0, minMs: 0, medianMs: 0, maxMs: 0 };
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
  return { n, minMs: sorted[0] ?? 0, medianMs: round(median), maxMs: sorted[n - 1] ?? 0 };
}

export function describeError(error: unknown): { name: string; message: string; code?: string; status?: number } {
  if (error instanceof Error) {
    const extra = error as Error & { code?: unknown; status?: unknown };
    return {
      name: error.name,
      message: error.message.slice(0, 600),
      ...(typeof extra.code === 'string' ? { code: extra.code } : {}),
      ...(typeof extra.status === 'number' ? { status: extra.status } : {}),
    };
  }
  return { name: 'NonError', message: String(error).slice(0, 600) };
}

const ACCOUNT_KEYS = /^(accountid|account_id|aaid|email|emailaddress|displayname|display_name|nickname|username|avatarurl|token|secret|authorization)$/i;

/** Evidence gets committed, so people and credentials are stripped out. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 12) return '<depth-limit>';
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = ACCOUNT_KEYS.test(key) ? '<redacted>' : redact(inner, depth + 1);
    }
    return out;
  }
  return value;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
