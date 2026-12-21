import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export class GitError extends Error {
  constructor(
    message: string,
    readonly args: readonly string[],
  ) {
    super(message);
  }
}

export async function git(repo: string, args: readonly string[], allowFailure = false): Promise<string> {
  try {
    const { stdout } = await run('git', ['-C', repo, ...args], { maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' });
    return stdout;
  } catch (error) {
    if (allowFailure) return '';
    const err = error as { stderr?: string; message: string };
    throw new GitError(`git ${args.join(' ')} failed: ${(err.stderr ?? err.message).trim()}`, args);
  }
}

export async function revParse(repo: string, ref: string): Promise<string> {
  return (await git(repo, ['rev-parse', '--verify', `${ref}^{commit}`])).trim();
}

export async function parents(repo: string, commit: string): Promise<string[]> {
  const line = (await git(repo, ['rev-list', '--parents', '-n', '1', commit])).trim();
  return line.split(' ').slice(1);
}

export interface CommitMeta {
  commit: string;
  author: string;
  authorTime: number;
  subject: string;
  body: string;
}

export async function commitMeta(repo: string, commit: string): Promise<CommitMeta> {
  const out = await git(repo, ['show', '-s', '--format=%H%x00%an%x00%at%x00%s%x00%B', commit]);
  const [hash, author, at, subject, body] = out.split('\0');
  return {
    commit: hash ?? commit,
    author: author ?? '',
    authorTime: Number(at ?? 0),
    subject: subject ?? '',
    body: (body ?? '').trim(),
  };
}

/** Tags whose history contains `commit`, oldest first by creation date. */
export async function tagsContaining(repo: string, commit: string): Promise<string[]> {
  const out = await git(
    repo,
    ['for-each-ref', '--sort=creatordate', '--format=%(refname:short)', '--contains', commit, 'refs/tags'],
    true,
  );
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

/** Local and remote branches whose history contains `commit`. */
export async function branchesContaining(repo: string, commit: string): Promise<string[]> {
  const out = await git(
    repo,
    ['for-each-ref', '--format=%(refname:short)', '--contains', commit, 'refs/heads', 'refs/remotes'],
    true,
  );
  return out
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s && !s.endsWith('/HEAD') && s !== 'origin');
}

/**
 * True when `branch` already holds a change equivalent to `fix` (for example a
 * cherry-pick), judged by patch-id. For a merge commit every commit the merge
 * brought in must have an equivalent on the branch.
 */
export async function hasEquivalentFix(repo: string, branch: string, fix: string, fixParents: string[]): Promise<boolean> {
  let out: string;
  if (fixParents.length > 1) {
    out = await git(repo, ['cherry', branch, fixParents[1]!, fixParents[0]!], true);
  } else {
    out = await git(repo, ['cherry', branch, fix, `${fix}^`], true);
  }
  const lines = out.split('\n').map((s) => s.trim()).filter(Boolean);
  if (lines.length === 0) return false;
  return lines.every((l) => l.startsWith('-'));
}

/**
 * True when the branch has, since the bug commit, a commit whose message names
 * the fix's issue key. Backports are often adapted by hand, so their patch
 * differs and `git cherry` misses them; projects that put the issue key in
 * every commit message still name it.
 */
export async function hasKeyedBackport(repo: string, branch: string, since: string, issueKey: string): Promise<boolean> {
  const escaped = issueKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const out = await git(
    repo,
    ['log', '--format=%H', '-E', `--grep=(^|[^A-Za-z0-9_-])${escaped}([^0-9]|$)`, `${since}..${branch}`],
    true,
  );
  return out.trim().length > 0;
}

/**
 * Whether `fix` applies to `branchRef` without a conflict, by the same three-way
 * merge `git cherry-pick` performs (mainline parent as the base). Nothing is
 * written to the branch: `git merge-tree --write-tree` only computes the result.
 * Returns null when it cannot tell, for example with git older than 2.40.
 */
export async function cherryPickCheck(
  repo: string,
  branchRef: string,
  fix: string,
  fixParents: string[],
): Promise<{ applies: 'clean' | 'conflict'; conflictedFiles: string[] } | null> {
  const mainline = fixParents[0];
  if (!mainline) return null;
  const args = ['-C', repo, 'merge-tree', '--write-tree', '--name-only', `--merge-base=${mainline}`, branchRef, fix];
  try {
    await run('git', args, { maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' });
    return { applies: 'clean', conflictedFiles: [] };
  } catch (error) {
    const err = error as { code?: number; stdout?: string };
    if (err.code !== 1 || typeof err.stdout !== 'string') return null;
    // Output: the tree id, then one conflicted path per line, then a blank line and messages.
    const lines = err.stdout.split('\n');
    const end = lines.indexOf('', 1);
    const files = lines.slice(1, end === -1 ? undefined : end).map((s) => s.trim()).filter(Boolean);
    return { applies: 'conflict', conflictedFiles: [...new Set(files)] };
  }
}
