import api, { assumeTrustedRoute } from '@forge/api';
import { describeError, round, summarize, type Summary } from './measure';

const BASE = '/2.0/repositories';
const seg = (value: string): string => encodeURIComponent(value);
const filePath = (path: string): string => path.split('/').map(seg).join('/');

/** Only these response headers are kept in evidence; the rest are listed by name. */
const SAFE_HEADER =
  /^(x-ratelimit|ratelimit|retry-after|x-accepted-oauth-scopes|x-oauth-scopes|x-credential-type|content-type|content-length|x-request-count|x-usage)/i;

export interface CallRecord {
  label: string;
  /** Method and path template, e.g. `GET /2.0/repositories/{workspace}/{repo}/filehistory/{commit}/{path}`. */
  endpoint: string;
  status: number | null;
  ok: boolean;
  ms: number;
  bytes: number | null;
  headers: Record<string, string>;
  headerNames: string[];
  error?: ReturnType<typeof describeError>;
}

interface CallInit {
  method?: string;
  body?: string | URLSearchParams;
  headers?: Record<string, string>;
}

interface CallResult {
  record: CallRecord;
  text: string | null;
}

export async function bb(label: string, endpoint: string, url: string, init?: CallInit): Promise<CallResult> {
  const start = performance.now();
  try {
    const response = await api.asApp().requestBitbucket(assumeTrustedRoute(url), init);
    const text = await response.text();
    const headers: Record<string, string> = {};
    const headerNames: string[] = [];
    response.headers.forEach((value, key) => {
      headerNames.push(key.toLowerCase());
      if (SAFE_HEADER.test(key)) headers[key.toLowerCase()] = value;
    });
    return {
      record: {
        label,
        endpoint,
        status: response.status,
        ok: response.ok,
        ms: round(performance.now() - start),
        bytes: Buffer.byteLength(text),
        headers,
        headerNames: headerNames.sort(),
      },
      text,
    };
  } catch (error) {
    return {
      record: {
        label,
        endpoint,
        status: null,
        ok: false,
        ms: round(performance.now() - start),
        bytes: null,
        headers: {},
        headerNames: [],
        error: describeError(error),
      },
      text: null,
    };
  }
}

function parse<T>(text: string | null): T | null {
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

const jsonInit = (method: string, body: unknown): CallInit => ({
  method,
  headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
  body: JSON.stringify(body),
});

// ---------------------------------------------------------------------------
// Probe: everything Origin needs to read after a fix PR merges.
// ---------------------------------------------------------------------------

interface PullRequestJson {
  title?: string;
  state?: string;
  merge_commit?: { hash?: string } | null;
  source?: { branch?: { name?: string }; commit?: { hash?: string } };
  destination?: { branch?: { name?: string }; commit?: { hash?: string } };
}
interface DiffstatJson {
  values?: Array<{ status?: string; old?: { path?: string } | null; new?: { path?: string } | null }>;
}
interface FileHistoryJson {
  values?: Array<{ path?: string; commit?: { hash?: string; date?: string } }>;
  next?: string;
}
interface RefsJson {
  values?: Array<{ name?: string; target?: { hash?: string } }>;
}
interface CommitJson {
  hash?: string;
  parents?: Array<{ hash?: string }>;
}
interface CommitsJson {
  values?: Array<{ hash?: string }>;
  next?: string;
}

export interface ContainmentCheck {
  ref: string;
  kind: 'tag' | 'branch';
  viaCommitsExclude: { contains: boolean | null; ms: number; status: number | null };
  viaMergeBase: { contains: boolean | null; ms: number; status: number | null };
  agree: boolean | null;
}

export interface ProbeEvidence {
  schema: 'origin.spike.bitbucket-probe/1';
  ranAt: string;
  pullRequest: {
    id: number;
    title: string | null;
    state: string | null;
    sourceBranch: string | null;
    destinationBranch: string | null;
    mergeCommit: string | null;
  };
  changedPaths: string[];
  probedPath: string | null;
  fileHistory: { entries: number; distinctPaths: string[]; hasNextPage: boolean } | null;
  containment: Array<{ role: string; commit: string; checks: ContainmentCheck[] }>;
  latency: Record<string, Summary & { endpoint: string }>;
  calls: CallRecord[];
  rateLimitHeaders: Record<string, string>;
  allHeaderNames: string[];
  totalCalls: number;
  totalMs: number;
  notes: string[];
}

export async function probePullRequest(input: {
  workspace: string;
  repo: string;
  prId: number;
  repeats?: number;
}): Promise<ProbeEvidence> {
  const started = performance.now();
  const repeats = input.repeats ?? 5;
  const repo = `${BASE}/${seg(input.workspace)}/${seg(input.repo)}`;
  const T = `${BASE}/{workspace}/{repo}`;
  const calls: CallRecord[] = [];
  const notes: string[] = [];
  const latency: ProbeEvidence['latency'] = {};

  const once = async (label: string, endpoint: string, url: string): Promise<string | null> => {
    const result = await bb(label, endpoint, url);
    calls.push(result.record);
    return result.record.ok ? result.text : null;
  };
  /** Runs the same GET several times and keeps the first body. */
  const repeated = async (label: string, endpoint: string, url: string): Promise<string | null> => {
    const samples: number[] = [];
    let first: string | null = null;
    for (let i = 0; i < repeats; i += 1) {
      const result = await bb(`${label}#${i + 1}`, endpoint, url);
      calls.push(result.record);
      if (!result.record.ok) {
        notes.push(`${label}: attempt ${i + 1} returned ${result.record.status ?? 'no response'}`);
        break;
      }
      samples.push(result.record.ms);
      if (i === 0) first = result.text;
    }
    if (samples.length > 0) latency[label] = { endpoint, ...summarize(samples) };
    return first;
  };

  // 1. Pull request, diffstat and diff.
  const pr = parse<PullRequestJson>(
    await once('pullrequest', `GET ${T}/pullrequests/{id}`, `${repo}/pullrequests/${input.prId}`),
  );
  const diffstat = parse<DiffstatJson>(
    await repeated(
      'pr-diffstat',
      `GET ${T}/pullrequests/{id}/diffstat`,
      `${repo}/pullrequests/${input.prId}/diffstat`,
    ),
  );
  await repeated('pr-diff', `GET ${T}/pullrequests/{id}/diff`, `${repo}/pullrequests/${input.prId}/diff`);
  await repeated('pr-patch', `GET ${T}/pullrequests/{id}/patch`, `${repo}/pullrequests/${input.prId}/patch`);

  const changedPaths = (diffstat?.values ?? [])
    .map((v) => v.new?.path ?? v.old?.path)
    .filter((p): p is string => typeof p === 'string');
  const probedPath = changedPaths[0] ?? null;

  // 2. Resolve the merge commit to a full hash, with its parents.
  const shortMerge = pr?.merge_commit?.hash ?? null;
  let mergeCommit: string | null = null;
  let fixParent: string | null = null;
  if (shortMerge) {
    const commit = parse<CommitJson>(
      await once('merge-commit', `GET ${T}/commit/{commit}`, `${repo}/commit/${seg(shortMerge)}`),
    );
    mergeCommit = commit?.hash ?? null;
    fixParent = commit?.parents?.[0]?.hash ?? null;
  } else {
    notes.push('pull request has no merge_commit; history probes skipped');
  }

  // 3. File history for a changed path, then contents and per-commit diff.
  let fileHistory: ProbeEvidence['fileHistory'] = null;
  let oldest: { hash: string; path: string } | null = null;
  const targets: Array<{ role: string; commit: string }> = [];
  if (mergeCommit && probedPath) {
    const historyUrl = `${repo}/filehistory/${seg(mergeCommit)}/${filePath(probedPath)}`;
    await once('filehistory-default', `GET ${T}/filehistory/{commit}/{path}`, `${historyUrl}?pagelen=100`);
    const fields = 'values.path,values.commit.hash,values.commit.date,next';
    const history = parse<FileHistoryJson>(
      await repeated(
        'filehistory',
        `GET ${T}/filehistory/{commit}/{path}?renames=true&fields=…`,
        `${historyUrl}?renames=true&pagelen=100&fields=${seg(fields)}`,
      ),
    );
    const entries = (history?.values ?? []).filter(
      (v): v is { path: string; commit: { hash: string } } =>
        typeof v.path === 'string' && typeof v.commit?.hash === 'string',
    );
    fileHistory = {
      entries: entries.length,
      distinctPaths: [...new Set(entries.map((e) => e.path))],
      hasNextPage: Boolean(history?.next),
    };
    const last = entries[entries.length - 1];
    if (last) oldest = { hash: last.commit.hash, path: last.path };
    // The newest entry is the fix; the one before it predates the fix. Some
    // refs hold one, both or neither, which is what makes the check meaningful.
    const [newest, previous] = entries;
    if (newest) targets.push({ role: 'newest-in-file-history', commit: newest.commit.hash });
    if (previous) targets.push({ role: 'previous-in-file-history', commit: previous.commit.hash });

    const at = fixParent ?? mergeCommit;
    await repeated(
      'src-at-commit',
      `GET ${T}/src/{commit}/{path}`,
      `${repo}/src/${seg(at)}/${filePath(probedPath)}`,
    );
    if (oldest) {
      await once(
        'src-at-oldest',
        `GET ${T}/src/{commit}/{path}`,
        `${repo}/src/${seg(oldest.hash)}/${filePath(oldest.path)}`,
      );
    }
    const middle = entries[Math.floor(entries.length / 2)];
    if (middle) {
      await repeated(
        'commit-diff-for-path',
        `GET ${T}/diff/{commit}?path={path}`,
        `${repo}/diff/${seg(middle.commit.hash)}?path=${seg(middle.path)}`,
      );
      await once('commit-patch', `GET ${T}/patch/{commit}`, `${repo}/patch/${seg(middle.commit.hash)}`);
    }
  }

  // 4. Which tags and branches contain a commit? There is no single endpoint,
  //    so two indirect methods are compared against each other.
  const refFields = seg('values.name,values.target.hash,next');
  const tags = parse<RefsJson>(
    await repeated('refs-tags', `GET ${T}/refs/tags`, `${repo}/refs/tags?pagelen=100&fields=${refFields}`),
  );
  const branches = parse<RefsJson>(
    await repeated('refs-branches', `GET ${T}/refs/branches`, `${repo}/refs/branches?pagelen=100&fields=${refFields}`),
  );
  const refs = [
    ...(tags?.values ?? []).map((r) => ({ kind: 'tag' as const, name: r.name, hash: r.target?.hash })),
    ...(branches?.values ?? []).map((r) => ({ kind: 'branch' as const, name: r.name, hash: r.target?.hash })),
  ].filter((r): r is { kind: 'tag' | 'branch'; name: string; hash: string } => Boolean(r.name && r.hash));

  const containment: ProbeEvidence['containment'] = [];
  const excludeSamples: number[] = [];
  const mergeBaseSamples: number[] = [];
  for (const target of targets) {
    const checks: ContainmentCheck[] = [];
    for (const ref of refs.slice(0, 12)) {
      const viaExclude = await bb(
        `contains-commits-exclude:${ref.name}`,
        `GET ${T}/commits?include={commit}&exclude={ref}`,
        `${repo}/commits?include=${seg(target.commit)}&exclude=${seg(ref.hash)}&pagelen=1&fields=${seg('values.hash')}`,
      );
      calls.push(viaExclude.record);
      const excludeBody = parse<CommitsJson>(viaExclude.text);
      const excludeContains = viaExclude.record.ok && excludeBody ? (excludeBody.values ?? []).length === 0 : null;
      if (viaExclude.record.ok) excludeSamples.push(viaExclude.record.ms);

      const viaBase = await bb(
        `contains-merge-base:${ref.name}`,
        `GET ${T}/merge-base/{commit}..{ref}`,
        `${repo}/merge-base/${seg(`${target.commit}..${ref.hash}`)}`,
      );
      calls.push(viaBase.record);
      const baseBody = parse<CommitJson>(viaBase.text);
      const baseContains = viaBase.record.ok && baseBody?.hash ? baseBody.hash === target.commit : null;
      if (viaBase.record.ok) mergeBaseSamples.push(viaBase.record.ms);

      checks.push({
        ref: ref.name,
        kind: ref.kind,
        viaCommitsExclude: { contains: excludeContains, ms: viaExclude.record.ms, status: viaExclude.record.status },
        viaMergeBase: { contains: baseContains, ms: viaBase.record.ms, status: viaBase.record.status },
        agree: excludeContains === null || baseContains === null ? null : excludeContains === baseContains,
      });
    }
    containment.push({ ...target, checks });
  }
  if (excludeSamples.length > 0) {
    latency['contains-commits-exclude'] = {
      endpoint: `GET ${T}/commits?include={commit}&exclude={ref}`,
      ...summarize(excludeSamples),
    };
  }
  if (mergeBaseSamples.length > 0) {
    latency['contains-merge-base'] = { endpoint: `GET ${T}/merge-base/{commit}..{ref}`, ...summarize(mergeBaseSamples) };
  }

  // 5. One page of the commit graph, the alternative to per-ref containment calls.
  const destination = pr?.destination?.branch?.name ?? null;
  if (destination) {
    await repeated(
      'commits-page',
      `GET ${T}/commits?include={ref}&pagelen=100&fields=…`,
      `${repo}/commits?include=${seg(destination)}&pagelen=100&fields=${seg('values.hash,values.parents.hash,values.date,next')}`,
    );
  }

  const rateLimitHeaders: Record<string, string> = {};
  const allHeaderNames = new Set<string>();
  for (const call of calls) {
    for (const name of call.headerNames) allHeaderNames.add(name);
    for (const [name, value] of Object.entries(call.headers)) {
      if (/ratelimit|retry-after|x-request-count|x-usage|x-credential-type/i.test(name)) rateLimitHeaders[name] = value;
    }
  }

  return {
    schema: 'origin.spike.bitbucket-probe/1',
    ranAt: new Date().toISOString(),
    pullRequest: {
      id: input.prId,
      title: pr?.title ?? null,
      state: pr?.state ?? null,
      sourceBranch: pr?.source?.branch?.name ?? null,
      destinationBranch: destination,
      mergeCommit,
    },
    changedPaths,
    probedPath,
    fileHistory,
    containment,
    latency,
    calls: calls.map((c) => ({ ...c, headerNames: [] })),
    rateLimitHeaders,
    allHeaderNames: [...allHeaderNames].sort(),
    totalCalls: calls.length,
    totalMs: round(performance.now() - started),
    notes,
  };
}

// ---------------------------------------------------------------------------
// Burst: how many Bitbucket calls does one invocation get?
// ---------------------------------------------------------------------------

export interface BurstEvidence {
  schema: 'origin.spike.burst/1';
  ranAt: string;
  endpoint: string;
  requested: number;
  succeeded: number;
  firstFailure: { index: number; status: number | null; body: string | null; error?: ReturnType<typeof describeError> } | null;
  perCall: Summary;
  totalMs: number;
  rateLimitHeaders: Record<string, string>;
}

/** Sends the same cheap GET `n` times in a row and stops at the first refusal. */
export async function burst(input: { workspace: string; repo: string; n: number }): Promise<BurstEvidence> {
  const started = performance.now();
  const endpoint = `GET ${BASE}/{workspace}/{repo}/refs/tags?pagelen=1`;
  const url = `${BASE}/${seg(input.workspace)}/${seg(input.repo)}/refs/tags?pagelen=1&fields=${seg('values.name')}`;
  const n = Math.max(1, Math.min(300, input.n));
  const samples: number[] = [];
  const rateLimitHeaders: Record<string, string> = {};
  let firstFailure: BurstEvidence['firstFailure'] = null;
  for (let i = 0; i < n; i += 1) {
    const result = await bb(`burst#${i + 1}`, endpoint, url);
    for (const [name, value] of Object.entries(result.record.headers)) {
      if (/ratelimit|retry-after/i.test(name)) rateLimitHeaders[name] = value;
    }
    if (!result.record.ok) {
      firstFailure = {
        index: i + 1,
        status: result.record.status,
        body: result.text === null ? null : result.text.slice(0, 300),
        ...(result.record.error ? { error: result.record.error } : {}),
      };
      break;
    }
    samples.push(result.record.ms);
  }
  return {
    schema: 'origin.spike.burst/1',
    ranAt: new Date().toISOString(),
    endpoint,
    requested: n,
    succeeded: samples.length,
    firstFailure,
    perCall: summarize(samples),
    totalMs: round(performance.now() - started),
    rateLimitHeaders,
  };
}

// ---------------------------------------------------------------------------
// Seeder: builds a small repository with a known history through the REST API,
// then opens (and optionally merges) a fix pull request.
// ---------------------------------------------------------------------------

const CALC_V1 = `// Basic arithmetic helpers.
function add(a, b) {
  return a + b;
}

function divide(a, b) {
  return b === 0 ? NaN : a / b;
}

function average(values) {
  return divide(values.reduce(add, 0), values.length);
}

module.exports = { add, divide, average };
`;
const CALC_BUG = CALC_V1.replace('return b === 0 ? NaN : a / b;', 'return a / b;');
const CALC_MOVED = CALC_BUG.replace('// Basic arithmetic helpers.', '// Arithmetic helpers used by the report module.');
const CALC_FIXED = CALC_MOVED.replace('return a / b;', 'return b === 0 ? 0 : a / b;');

export interface SeedEvidence {
  schema: 'origin.spike.seed/1';
  ranAt: string;
  repoSlug: string;
  created: boolean;
  commits: Record<string, string | null>;
  tags: string[];
  branches: string[];
  pullRequestId: number | null;
  merged: boolean | null;
  steps: CallRecord[];
  notes: string[];
}

export async function seedRepository(input: {
  workspace: string;
  slug: string;
  issueKey: string;
  merge: boolean;
}): Promise<SeedEvidence> {
  const repo = `${BASE}/${seg(input.workspace)}/${seg(input.slug)}`;
  const T = `${BASE}/{workspace}/{repo}`;
  const steps: CallRecord[] = [];
  const notes: string[] = [];
  const evidence: SeedEvidence = {
    schema: 'origin.spike.seed/1',
    ranAt: new Date().toISOString(),
    repoSlug: input.slug,
    created: false,
    commits: {},
    tags: [],
    branches: [],
    pullRequestId: null,
    merged: null,
    steps,
    notes,
  };

  const step = async (label: string, endpoint: string, url: string, init?: CallInit): Promise<CallResult> => {
    const result = await bb(label, endpoint, url, init);
    steps.push(result.record);
    if (!result.record.ok) notes.push(`${label}: ${result.record.status ?? 'no response'} ${(result.text ?? '').slice(0, 300)}`);
    return result;
  };

  const exists = await step('repo-exists', `GET ${T}`, repo);
  if (exists.record.ok) {
    notes.push('repository already exists; choose another slug to seed again');
    return evidence;
  }

  const create = await step(
    'repo-create',
    `POST ${T}`,
    repo,
    jsonInit('POST', {
      scm: 'git',
      is_private: true,
      description: 'Origin platform spike fixture. Safe to delete.',
    }),
  );
  if (!create.record.ok) return evidence;
  evidence.created = true;

  const head = async (branch: string): Promise<string | null> => {
    const result = await step(
      `head:${branch}`,
      `GET ${T}/commits?include={ref}`,
      `${repo}/commits?include=${seg(branch)}&pagelen=1&fields=${seg('values.hash')}`,
    );
    return parse<CommitsJson>(result.text)?.values?.[0]?.hash ?? null;
  };

  const commit = async (args: {
    label: string;
    branch: string;
    message: string;
    files: Record<string, string>;
    remove?: string[];
    parent?: string;
  }): Promise<string | null> => {
    const form = new URLSearchParams();
    form.set('message', args.message);
    form.set('branch', args.branch);
    form.set('author', 'Origin Spike <spike@example.invalid>');
    if (args.parent) form.set('parents', args.parent);
    for (const [path, content] of Object.entries(args.files)) form.set(`/${path}`, content);
    for (const path of args.remove ?? []) form.append('files', `/${path}`);
    const result = await step(`commit:${args.label}`, `POST ${T}/src`, `${repo}/src`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (!result.record.ok) return null;
    const hash = await head(args.branch);
    evidence.commits[args.label] = hash;
    return hash;
  };

  const c1 = await commit({
    label: 'c1-initial',
    branch: 'main',
    message: 'Add arithmetic helpers',
    files: { 'src/calc.js': CALC_V1, 'README.md': '# Fixture\n\nSmall repository with a known history.\n' },
  });
  if (!c1) return evidence;

  const c2 = await commit({
    label: 'c2-introduces-bug',
    branch: 'main',
    message: 'Simplify divide',
    files: { 'src/calc.js': CALC_BUG },
  });
  if (!c2) return evidence;

  const ref = async (kind: 'tags' | 'branches', name: string, hash: string): Promise<void> => {
    const result = await step(
      `${kind}:${name}`,
      `POST ${T}/refs/${kind}`,
      `${repo}/refs/${kind}`,
      jsonInit('POST', { name, target: { hash } }),
    );
    if (result.record.ok) (kind === 'tags' ? evidence.tags : evidence.branches).push(name);
  };
  await ref('tags', 'v1.0.0', c2);
  await ref('branches', 'release/1.0', c2);

  const c3 = await commit({
    label: 'c3-rename',
    branch: 'main',
    message: 'Move calc into math/',
    files: { 'src/math/calc.js': CALC_MOVED },
    remove: ['src/calc.js'],
  });
  if (!c3) return evidence;

  const c4 = await commit({
    label: 'c4-unrelated',
    branch: 'main',
    message: 'Describe the fixture',
    files: { 'README.md': '# Fixture\n\nSmall repository with a known history.\n\nUsed by a platform spike.\n' },
  });
  if (!c4) return evidence;
  await ref('tags', 'v1.1.0', c4);

  const fixBranch = `fix/${input.issueKey}-divide-by-zero`;
  const c5 = await commit({
    label: 'c5-fix',
    branch: fixBranch,
    parent: c4,
    message: `${input.issueKey} Guard divide against zero`,
    files: { 'src/math/calc.js': CALC_FIXED },
  });
  if (!c5) return evidence;
  evidence.branches.push(fixBranch);

  const pr = await step(
    'pullrequest-create',
    `POST ${T}/pullrequests`,
    `${repo}/pullrequests`,
    jsonInit('POST', {
      title: `${input.issueKey} Guard divide against zero`,
      description: `Fixes ${input.issueKey}.`,
      source: { branch: { name: fixBranch } },
      destination: { branch: { name: 'main' } },
      close_source_branch: false,
    }),
  );
  const prId = parse<{ id?: number }>(pr.text)?.id ?? null;
  evidence.pullRequestId = prId;
  if (prId === null || !input.merge) return evidence;

  const merge = await step(
    'pullrequest-merge',
    `POST ${T}/pullrequests/{id}/merge`,
    `${repo}/pullrequests/${prId}/merge`,
    jsonInit('POST', {
      type: 'pullrequest',
      message: `Merged in ${fixBranch} (pull request #${prId})`,
      merge_strategy: 'merge_commit',
      close_source_branch: false,
    }),
  );
  evidence.merged = merge.record.ok;
  return evidence;
}

/** Opens one more fix PR on an already seeded repository, for a manual merge. */
export async function openFollowUpPullRequest(input: {
  workspace: string;
  slug: string;
  issueKey: string;
  merge: boolean;
}): Promise<SeedEvidence> {
  const repo = `${BASE}/${seg(input.workspace)}/${seg(input.slug)}`;
  const T = `${BASE}/{workspace}/{repo}`;
  const steps: CallRecord[] = [];
  const notes: string[] = [];
  const evidence: SeedEvidence = {
    schema: 'origin.spike.seed/1',
    ranAt: new Date().toISOString(),
    repoSlug: input.slug,
    created: false,
    commits: {},
    tags: [],
    branches: [],
    pullRequestId: null,
    merged: null,
    steps,
    notes,
  };
  const step = async (label: string, endpoint: string, url: string, init?: CallInit): Promise<CallResult> => {
    const result = await bb(label, endpoint, url, init);
    steps.push(result.record);
    if (!result.record.ok) notes.push(`${label}: ${result.record.status ?? 'no response'} ${(result.text ?? '').slice(0, 300)}`);
    return result;
  };

  const stamp = Date.now().toString(36);
  const branch = `fix/${input.issueKey}-readme-${stamp}`;
  const form = new URLSearchParams();
  form.set('message', `${input.issueKey} Note the rounding behaviour`);
  form.set('branch', branch);
  form.set('author', 'Origin Spike <spike@example.invalid>');
  form.set('/README.md', `# Fixture\n\nSmall repository with a known history.\n\nUsed by a platform spike (${stamp}).\n`);
  const commit = await step('commit:follow-up', `POST ${T}/src`, `${repo}/src`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  if (!commit.record.ok) return evidence;
  evidence.branches.push(branch);

  const pr = await step(
    'pullrequest-create',
    `POST ${T}/pullrequests`,
    `${repo}/pullrequests`,
    jsonInit('POST', {
      title: `${input.issueKey} Note the rounding behaviour`,
      source: { branch: { name: branch } },
      destination: { branch: { name: 'main' } },
      close_source_branch: true,
    }),
  );
  const prId = parse<{ id?: number }>(pr.text)?.id ?? null;
  evidence.pullRequestId = prId;
  if (prId === null || !input.merge) return evidence;

  const merge = await step(
    'pullrequest-merge',
    `POST ${T}/pullrequests/{id}/merge`,
    `${repo}/pullrequests/${prId}/merge`,
    jsonInit('POST', { type: 'pullrequest', merge_strategy: 'merge_commit', close_source_branch: true }),
  );
  evidence.merged = merge.record.ok;
  return evidence;
}
