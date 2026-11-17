import api, { route } from '@forge/api';
import kvs from '@forge/kvs';
import { installationIds, maskAri, snapshotContext, type ContextSnapshot } from './context';
import { describeError, round } from './measure';

interface Attempt {
  name: string;
  what: string;
  ok: boolean;
  status: number | null;
  ms: number;
  detail?: string;
  error?: ReturnType<typeof describeError>;
}

interface Marker {
  writtenFrom: string;
  at: string;
}

export interface CrossContextEvidence {
  schema: 'origin.spike.cross-context/1';
  ranAt: string;
  /** Where this invocation came from, e.g. `ari:cloud:bitbucket::workspace/<id>`. */
  invokedFrom: string;
  context: ContextSnapshot;
  knows: { cloudId: 'installation' | 'storage' | 'env' | null; workspaceId: 'installation' | 'storage' | 'env' | null };
  attempts: Attempt[];
  sharedStorage: { markerFoundFrom: string | null; markerAt: string | null; sameContext: boolean | null };
}

const MARKER_KEY = 'xctx:marker';
const CLOUD_ID_KEY = 'xctx:cloud-id';
const WORKSPACE_ID_KEY = 'xctx:workspace-id';

async function attempt(name: string, what: string, call: () => Promise<{ status: number; ok: boolean; text: () => Promise<string> }>): Promise<Attempt> {
  const start = performance.now();
  try {
    const response = await call();
    const text = await response.text();
    return {
      name,
      what,
      ok: response.ok,
      status: response.status,
      ms: round(performance.now() - start),
      ...(response.ok ? {} : { detail: text.slice(0, 300) }),
    };
  } catch (error) {
    return { name, what, ok: false, status: null, ms: round(performance.now() - start), error: describeError(error) };
  }
}

/**
 * Answers, from inside whichever product invoked the function: can this
 * invocation reach Jira, can it reach Bitbucket, and does it see storage
 * written from the other side?
 */
export async function probeCrossContext(installContext: string | undefined): Promise<CrossContextEvidence> {
  const invokedFrom = installContext ? maskAri(installContext) : 'unknown';
  const fromInstallation = installationIds();

  // Read before writing, so the marker found is the other invocation's.
  const [marker, storedCloudId, storedWorkspaceId] = await Promise.all([
    kvs.get<Marker>(MARKER_KEY).catch(() => undefined),
    kvs.get<string>(CLOUD_ID_KEY).catch(() => undefined),
    kvs.get<string>(WORKSPACE_ID_KEY).catch(() => undefined),
  ]);

  const fromArn = (kind: 'site' | 'workspace'): string | null => {
    const match = installContext ? new RegExp(`::${kind}/(.+)$`).exec(installContext) : null;
    return match?.[1] ?? null;
  };
  const ownCloudId = fromInstallation.cloudId ?? fromArn('site');
  const ownWorkspaceId = fromInstallation.workspaceId ?? fromArn('workspace');

  const cloudId = ownCloudId ?? storedCloudId ?? process.env.JIRA_CLOUD_ID ?? null;
  const workspaceId = ownWorkspaceId ?? storedWorkspaceId ?? process.env.BITBUCKET_WORKSPACE_ID ?? null;
  const knows: CrossContextEvidence['knows'] = {
    cloudId: ownCloudId ? 'installation' : storedCloudId ? 'storage' : process.env.JIRA_CLOUD_ID ? 'env' : null,
    workspaceId: ownWorkspaceId
      ? 'installation'
      : storedWorkspaceId
        ? 'storage'
        : process.env.BITBUCKET_WORKSPACE_ID
          ? 'env'
          : null,
  };

  const attempts: Attempt[] = [];
  attempts.push(
    await attempt('requestJira', 'asApp().requestJira(GET /rest/api/3/project/search)', () =>
      api.asApp().requestJira(route`/rest/api/3/project/search?maxResults=1`),
    ),
  );
  if (cloudId) {
    attempts.push(
      await attempt(
        'withContext.requestJira',
        'asApp().withContext(ari:cloud:jira::site/<id>).requestJira(GET /rest/api/3/project/search)',
        () =>
          api
            .asApp()
            .withContext(`ari:cloud:jira::site/${cloudId}`)
            .requestJira(route`/rest/api/3/project/search?maxResults=1`),
      ),
    );
  }
  if (workspaceId) {
    const workspace = workspaceId.startsWith('{') ? workspaceId : `{${workspaceId}}`;
    attempts.push(
      await attempt('requestBitbucket', 'asApp().requestBitbucket(GET /2.0/repositories/{workspace})', () =>
        api.asApp().requestBitbucket(route`/2.0/repositories/${workspace}?pagelen=1`),
      ),
    );
  } else {
    attempts.push(
      await attempt('requestBitbucket', 'asApp().requestBitbucket(GET /2.0/workspaces)', () =>
        api.asApp().requestBitbucket(route`/2.0/workspaces?pagelen=1`),
      ),
    );
  }

  // Leave breadcrumbs for the invocation that arrives from the other product.
  await kvs.set(MARKER_KEY, { writtenFrom: invokedFrom, at: new Date().toISOString() } satisfies Marker).catch(() => undefined);
  if (ownCloudId) await kvs.set(CLOUD_ID_KEY, ownCloudId).catch(() => undefined);
  if (ownWorkspaceId) await kvs.set(WORKSPACE_ID_KEY, ownWorkspaceId).catch(() => undefined);

  return {
    schema: 'origin.spike.cross-context/1',
    ranAt: new Date().toISOString(),
    invokedFrom,
    context: snapshotContext(),
    knows,
    attempts,
    sharedStorage: {
      markerFoundFrom: marker?.writtenFrom ?? null,
      markerAt: marker?.at ?? null,
      sameContext: marker ? marker.writtenFrom === invokedFrom : null,
    },
  };
}
