import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Heading, Lozenge, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

interface PanelData {
  issueKey: string | null;
  stored: {
    receivedAt: string;
    via: string;
    report: {
      pullRequest: { id: number; title: string; mergeCommit: string | null };
      changedPaths: string[];
    };
  } | null;
  lastReceived: { issueKey: string | null; receivedAt: string; via: string } | null;
}

const App = () => {
  const [data, setData] = useState<PanelData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // No invoke metadata is requested, so the response is the resolver's return value.
    invoke<PanelData>('getReport')
      .then((response) => setData(response as PanelData))
      .catch((reason: unknown) => setError(String(reason)));
  }, []);

  if (error) return <Text>Could not load the report: {error}</Text>;
  if (!data) return <Text>Loading…</Text>;
  if (!data.stored) {
    return (
      <Stack space="space.100">
        <Lozenge>No report yet</Lozenge>
        <Text>
          Nothing has been received for {data.issueKey ?? 'this issue'}.
          {data.lastReceived ? ` Last delivery: ${data.lastReceived.issueKey ?? 'unlinked'} at ${data.lastReceived.receivedAt}.` : ''}
        </Text>
      </Stack>
    );
  }

  const { report, receivedAt, via } = data.stored;
  return (
    <Stack space="space.100">
      <Heading size="small">Fix received</Heading>
      <Lozenge appearance="success">{via}</Lozenge>
      <Text>
        Pull request #{report.pullRequest.id}: {report.pullRequest.title}
      </Text>
      <Text>Merge commit: {report.pullRequest.mergeCommit ?? 'unknown'}</Text>
      <Text>Changed: {report.changedPaths.join(', ') || 'none'}</Text>
      <Text>Received {receivedAt}</Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
