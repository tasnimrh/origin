import { SIGNATURE_HEADER, TIMESTAMP_HEADER, type OriginReport, sign } from '@origin/core';

export interface PostResult {
  status: number;
  body: string;
}

/** Sends a signed report to the Jira app's web trigger. */
export async function postReport(url: string, secret: string, report: OriginReport, nowMs = Date.now()): Promise<PostResult> {
  const body = JSON.stringify(report);
  const timestamp = String(nowMs);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [TIMESTAMP_HEADER]: timestamp,
      [SIGNATURE_HEADER]: sign(secret, timestamp, body),
    },
    body,
  });
  return { status: response.status, body: await response.text() };
}
