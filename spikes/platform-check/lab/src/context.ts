import { getAppContext } from '@forge/api';
import { describeError } from './measure';

export interface ContextSnapshot {
  environmentType: string | null;
  moduleKey: string | null;
  appVersion: string | null;
  remainingMsAtStart: number | null;
  /** Site and workspace ids are replaced by booleans so evidence stays shareable. */
  installationContexts: Array<{ ari: string; hasCloudId: boolean; hasWorkspaceId: boolean }>;
  node: string;
  arch: string;
  cwd: string;
  heapUsedMb: number;
  rssMb: number;
  error?: ReturnType<typeof describeError>;
}

const mb = (bytes: number): number => Math.round((bytes / 1024 / 1024) * 10) / 10;

/** Keeps the ARI shape (`ari:cloud:jira::site/…`) but drops the identifier. */
export const maskAri = (ari: string): string => ari.replace(/\/[^/]+$/, '/<id>');

export function snapshotContext(): ContextSnapshot {
  const memory = process.memoryUsage();
  const base = {
    node: process.version,
    arch: process.arch,
    cwd: process.cwd(),
    heapUsedMb: mb(memory.heapUsed),
    rssMb: mb(memory.rss),
  };
  try {
    const ctx = getAppContext();
    return {
      environmentType: ctx.environmentType ?? null,
      moduleKey: ctx.moduleKey ?? null,
      appVersion: ctx.appVersion ?? null,
      remainingMsAtStart: ctx.invocationRemainingTimeInMillis(),
      installationContexts: (ctx.installation?.contexts ?? []).map((c) => ({
        ari: maskAri(c.toString()),
        hasCloudId: Boolean(c.cloudId),
        hasWorkspaceId: Boolean(c.workspaceId),
      })),
      ...base,
    };
  } catch (error) {
    return {
      environmentType: null,
      moduleKey: null,
      appVersion: null,
      remainingMsAtStart: null,
      installationContexts: [],
      ...base,
      error: describeError(error),
    };
  }
}

/** Raw context ids for use inside the app only. Never return these to a caller. */
export function installationIds(): { cloudId: string | null; workspaceId: string | null } {
  try {
    const contexts = getAppContext().installation?.contexts ?? [];
    return {
      cloudId: contexts.find((c) => c.cloudId)?.cloudId ?? null,
      workspaceId: contexts.find((c) => c.workspaceId)?.workspaceId ?? null,
    };
  } catch {
    return { cloudId: null, workspaceId: null };
  }
}
