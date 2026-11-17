/** What the Bitbucket side sends to the Jira side after a fix PR merges. */
export interface FixReport {
  schema: 'origin.spike.fix-report/1';
  /** Stable across retries so the receiver can drop duplicates. */
  deliveryId: string;
  issueKey: string | null;
  pullRequest: {
    id: number;
    title: string;
    mergeCommit: string | null;
    sourceBranch: string | null;
    destinationBranch: string | null;
  };
  changedPaths: string[];
  sentAt: string;
}

export interface IngestAck {
  schema: 'origin.spike.ingest-ack/1';
  deliveryId: string;
  stored: boolean;
  duplicate: boolean;
  /** Whether the receiver could see the issue through the Jira REST API. */
  issueVisible: boolean | null;
  receivedAt: string;
}

/** Jira issue keys look like ABC-123. Returns the first one found, upper-cased. */
export function findIssueKey(...texts: Array<string | null | undefined>): string | null {
  for (const text of texts) {
    if (!text) continue;
    const match = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,9}-[1-9][0-9]{0,6})(?![A-Za-z0-9])/.exec(text);
    if (match?.[1]) return match[1].toUpperCase();
  }
  return null;
}
