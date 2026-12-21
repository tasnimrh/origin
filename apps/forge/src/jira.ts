import api, { route } from '@forge/api';
import type { IssueLinkView, LinkType } from './lib/logic';

type Who = 'user' | 'app';

function client(who: Who) {
  return who === 'user' ? api.asUser() : api.asApp();
}

export class JiraError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function json<T>(response: { ok: boolean; status: number; text: () => Promise<string> }, what: string): Promise<T> {
  const text = await response.text();
  if (!response.ok) {
    let detail = text.slice(0, 300);
    try {
      const parsed = JSON.parse(text) as { errorMessages?: string[]; errors?: Record<string, string> };
      detail = [...(parsed.errorMessages ?? []), ...Object.values(parsed.errors ?? {})].join('; ') || detail;
    } catch {
      // keep raw text
    }
    throw new JiraError(`${what} failed (HTTP ${response.status}): ${detail}`, response.status);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

export interface IssueSummary {
  key: string;
  id: string;
  fields: {
    summary: string;
    project: { id: string; key: string };
    issuetype: { name: string };
    versions?: { id: string; name: string }[];
    issuelinks?: IssueLinkView[];
  };
}

/** Returns null when the issue does not exist or the caller cannot see it. */
export async function getIssue(who: Who, key: string): Promise<IssueSummary | null> {
  const res = await client(who).requestJira(route`/rest/api/3/issue/${key}?fields=summary,project,issuetype,versions,issuelinks`);
  if (res.status === 404 || res.status === 403 || res.status === 401) return null;
  return json<IssueSummary>(res, `Reading ${key}`);
}

export async function canEditIssue(key: string): Promise<boolean> {
  const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?issueKey=${key}&permissions=EDIT_ISSUES,LINK_ISSUES`);
  if (!res.ok) return false;
  const body = (await res.json()) as { permissions: Record<string, { havePermission: boolean }> };
  return Boolean(body.permissions.EDIT_ISSUES?.havePermission && body.permissions.LINK_ISSUES?.havePermission);
}

export async function isJiraAdmin(): Promise<boolean> {
  const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
  if (!res.ok) return false;
  const body = (await res.json()) as { permissions: Record<string, { havePermission: boolean }> };
  return Boolean(body.permissions.ADMINISTER?.havePermission);
}

export async function linkTypes(): Promise<LinkType[]> {
  const body = await json<{ issueLinkTypes: LinkType[] }>(await api.asUser().requestJira(route`/rest/api/3/issueLinkType`), 'Reading link types');
  return body.issueLinkTypes;
}

export async function createLink(typeName: string, inwardKey: string, outwardKey: string): Promise<void> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issueLink`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ type: { name: typeName }, inwardIssue: { key: inwardKey }, outwardIssue: { key: outwardKey } }),
  });
  await json(res, 'Creating the issue link');
}

export async function deleteLink(id: string): Promise<void> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issueLink/${id}`, { method: 'DELETE' });
  await json(res, 'Removing the reversed link');
}

export async function addComment(key: string, body: unknown): Promise<void> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ body }),
  });
  await json(res, `Commenting on ${key}`);
}

export async function projectVersions(projectIdOrKey: string): Promise<{ id: string; name: string }[]> {
  return json<{ id: string; name: string }[]>(
    await api.asUser().requestJira(route`/rest/api/3/project/${projectIdOrKey}/versions`),
    'Reading project versions',
  );
}

export async function createVersion(projectId: string, name: string): Promise<{ id: string; name: string }> {
  const res = await api.asUser().requestJira(route`/rest/api/3/version`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ name, projectId: Number(projectId), description: 'Created by Origin from a release tag' }),
  });
  return json<{ id: string; name: string }>(res, `Creating version ${name}`);
}

export async function addAffectsVersions(key: string, versionIds: string[]): Promise<void> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ update: { versions: versionIds.map((id) => ({ add: { id } })) } }),
  });
  await json(res, `Setting Affects versions on ${key}`);
}

export interface ProjectInfo {
  id: string;
  key: string;
  name: string;
  issueTypes: { id: string; name: string; subtask: boolean }[];
}

export async function getProject(key: string): Promise<ProjectInfo | null> {
  const res = await api.asUser().requestJira(route`/rest/api/3/project/${key}`);
  if (res.status === 404 || res.status === 403) return null;
  return json<ProjectInfo>(res, `Reading project ${key}`);
}

export async function createIssue(projectId: string, issueTypeId: string, summary: string, description: unknown): Promise<string> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ fields: { project: { id: projectId }, issuetype: { id: issueTypeId }, summary, description } }),
  });
  const body = await json<{ key: string }>(res, 'Creating an issue');
  return body.key;
}

export interface NewIssue {
  projectId: string;
  issueTypeId: string;
  summary: string;
  description: unknown;
}

/** Creates up to 50 issues in one request and returns their keys in input order. */
export async function createIssuesBulk(issues: NewIssue[]): Promise<string[]> {
  if (issues.length === 0) return [];
  if (issues.length > 50) throw new Error('At most 50 issues per bulk request');
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/bulk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      issueUpdates: issues.map((i) => ({
        fields: { project: { id: i.projectId }, issuetype: { id: i.issueTypeId }, summary: i.summary, description: i.description },
      })),
    }),
  });
  const body = await json<{ issues?: { key: string }[]; errors?: { failedElementNumber: number; elementErrors?: { errorMessages?: string[]; errors?: Record<string, string> } }[] }>(
    res,
    'Creating issues',
  );
  const errors = body.errors ?? [];
  if (errors.length > 0) {
    const first = errors[0]!;
    const detail = [...(first.elementErrors?.errorMessages ?? []), ...Object.values(first.elementErrors?.errors ?? {})].join('; ');
    throw new JiraError(`Creating issues failed for ${errors.length} of ${issues.length}: ${detail}`, 400);
  }
  const keys = (body.issues ?? []).map((i) => i.key);
  if (keys.length !== issues.length) throw new JiraError(`Jira created ${keys.length} of ${issues.length} issues`, 500);
  return keys;
}

/** Issues matching a JQL query that the current user can see (at most `max`). */
export async function searchIssues(jql: string, max = 20): Promise<{ key: string; fields: { summary: string } }[]> {
  const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jql, fields: ['summary'], maxResults: max }),
  });
  const body = await json<{ issues?: { key: string; fields: { summary: string } }[] }>(res, 'Searching issues');
  return body.issues ?? [];
}
