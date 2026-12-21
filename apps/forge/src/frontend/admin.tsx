import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  CodeBlock,
  Heading,
  Label,
  Link,
  LoadingButton,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';

interface AdminState {
  hasSecret: boolean;
  url: string;
  demoCount: number;
}

const pipelinesStep = (url: string) => `# bitbucket-pipelines.yml (main branch)
clone:
  depth: full
pipelines:
  branches:
    main:
      - step:
          name: Origin
          image: node:22
          script:
            - git clone --depth 1 https://github.com/tasnimrh/origin /tmp/origin
            - (cd /tmp/origin && npm ci && npm run build)
            - git fetch origin '+refs/heads/*:refs/remotes/origin/*' --tags
            - node /tmp/origin/packages/runner/dist/cli.js --repo . --fix HEAD --require-issue --post "${url}"
          # Add ORIGIN_SECRET as a secured repository variable.`;

const App = () => {
  const [state, setState] = useState<AdminState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [projectKey, setProjectKey] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [demoResult, setDemoResult] = useState<string | null>(null);
  const [featured, setFeatured] = useState<{ key: string; label: string }[]>([]);

  const load = async () => {
    try {
      setState((await invoke('getAdmin')) as AdminState);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const rotate = async () => {
    setBusy('rotate');
    try {
      const r = (await invoke('rotateSecret')) as { secret: string };
      setSecret(r.secret);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const loadDemo = async () => {
    setBusy('demo');
    setDemoResult(null);
    setError(null);
    try {
      // The server does one step per call under Forge's time limit and remembers its progress, so keep calling until done.
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const r = (await invoke('loadDemo', { projectKey, fresh: attempt === 0 })) as {
          total: number;
          stored: number;
          done: boolean;
          step: string;
          bugs: string[];
          featured?: { key: string; label: string }[];
        };
        if (r.done) {
          setDemoResult(`Created ${r.total} demo bugs: ${r.bugs.join(', ')}. Open any of them and look at the Origin panel.`);
          setFeatured(r.featured ?? []);
          return;
        }
        setDemoResult(`Working: created ${r.step}...`);
      }
      setError('Demo loading did not finish. Click Load demo data again to resume.');
    } catch (e) {
      setError(`${e instanceof Error ? e.message : String(e)} Click Load demo data again to resume; nothing is created twice.`);
    } finally {
      setBusy(null);
    }
  };

  if (!state && !error) return <Spinner label="Loading" />;

  return (
    <Stack space="space.300">
      <Text>
        Origin tells you which change introduced a bug, which releases shipped it, and which maintained branches still lack the fix.
        A small runner traces the history in CI when a fix merges and sends a signed report here.
      </Text>
      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}

      {state && (
        <Stack space="space.150">
          <Heading size="medium">1. Try it with demo data</Heading>
          <Text>
            {`Creates ${state.demoCount} bugs (and the tickets that introduced them) in a project you choose, using real traces from a public open-source repository. Use a test project.`}
          </Text>
          <Label labelFor="project">Project key</Label>
          <Textfield id="project" name="project" placeholder="e.g. DEMO" onChange={(e) => setProjectKey(e.target.value)} />
          <LoadingButton appearance="primary" isLoading={busy === 'demo'} isDisabled={!projectKey || busy !== null} onClick={loadDemo}>
            Load demo data
          </LoadingButton>
          {demoResult && (
            <SectionMessage appearance="success">
              <Stack space="space.100">
                <Text>{demoResult}</Text>
                {featured.map((f) => (
                  <Link key={f.key} href={`/browse/${f.key}`} openNewTab>
                    {`${f.key}: ${f.label}`}
                  </Link>
                ))}
              </Stack>
            </SectionMessage>
          )}
        </Stack>
      )}

      {state && (
        <Stack space="space.150">
          <Heading size="medium">2. Connect your repository</Heading>
          <Text>Reports are accepted only when signed with this site's secret.</Text>
          <Text>{state.hasSecret ? 'A secret is set. Generating a new one invalidates the old one.' : 'No secret yet.'}</Text>
          {secret && (
            <SectionMessage appearance="warning" title="Copy this secret now">
              <Text>It is shown once. Store it as the secured variable ORIGIN_SECRET in your CI.</Text>
              <CodeBlock text={secret} language="text" />
            </SectionMessage>
          )}
          <Button isDisabled={busy !== null} onClick={rotate}>
            {state.hasSecret ? 'Generate a new secret' : 'Generate secret'}
          </Button>
          <Text>Web trigger URL for the runner:</Text>
          <CodeBlock text={state.url} language="text" />
          <Text>Bitbucket Pipelines example. GitHub Actions, branch patterns and release-tag filters are covered in the CI guide:</Text>
          <Link href="https://github.com/tasnimrh/origin/blob/main/docs/ci.md" openNewTab>
            CI setup guide
          </Link>
          <CodeBlock text={pipelinesStep(state.url)} language="yaml" />
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
