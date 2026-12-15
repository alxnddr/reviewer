import { lstat, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { BranchName, GitResult } from "../../shared/git";
import type {
  LocalBranch,
  LocalBranchesResponse,
  LocalRepo,
} from "../../shared/local-branches-ipc";
import {
  commitsAhead,
  listBranchTips,
  listWorktrees,
  resolveCommit,
  remoteDefaultBranch,
  userEmail,
  type BranchTip,
} from "../git/ops";
import type { GitRunner } from "../git/runner";
import { realPath } from "../pull-request/worktrees";
import { branchLocation } from "./locations";

// The reader's own branches, found under the projects folders main keeps. Electron-free, its git
// and clock handed in, so it runs under plain node against temp repositories (`scan.test.ts`).
//
// The walk is bounded three ways (depth, folders visited, repositories found) and follows no
// link, so a link back up the tree cannot loop it. Every git read here is a read that runs no
// hook and asks no fsmonitor (no `status`): these are the reader's repositories, but a scan runs
// whenever the start screen asks, and should cost them nothing they did not choose.

/** How far below a projects folder a repository is looked for: `folder/a/b/repo`. */
export const SCAN_DEPTH = 3;
export const MAX_DIRECTORIES = 2000;
export const MAX_REPOS = 100;
export const BRANCHES_PER_REPO = 5;
export const BRANCHES_MAX = 40;
/** A branch whose tip was committed longer ago than this is not one the reader is working on. */
export const RECENT_MS = 30 * 24 * 60 * 60 * 1000;
/** Repositories read at once: each read is a handful of git spawns. */
export const GIT_CONCURRENCY = 4;
/** How long a scan answers again without asking git, unless forced. */
export const SCAN_MEMO_MS = 60_000;

const SKIPPED_DIRECTORIES = new Set(["node_modules"]);

type FoundRepos = { candidates: string[]; unreadable: string[] };

async function isRepository(dir: string): Promise<boolean> {
  try {
    await lstat(join(dir, ".git"));
    return true;
  } catch {
    return false;
  }
}

async function isFolder(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function childFolders(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          !entry.name.startsWith(".") &&
          !SKIPPED_DIRECTORIES.has(entry.name),
      )
      .map((entry) => join(dir, entry.name))
      .toSorted();
  } catch {
    return [];
  }
}

/** Breadth first under every folder, stopping at a repository, until a cap is reached. */
export async function findRepositories(folders: readonly string[]): Promise<FoundRepos> {
  const candidates: string[] = [];
  const unreadable: string[] = [];
  const queue: { dir: string; depth: number }[] = [];
  for (const folder of folders) {
    if (await isFolder(folder)) {
      queue.push({ dir: folder, depth: 0 });
    } else {
      unreadable.push(folder);
    }
  }
  let visited = 0;
  for (
    let next = queue.shift();
    next !== undefined && visited < MAX_DIRECTORIES && candidates.length < MAX_REPOS;
    next = queue.shift()
  ) {
    visited += 1;
    if (await isRepository(next.dir)) {
      candidates.push(next.dir);
    } else if (next.depth < SCAN_DEPTH) {
      const depth = next.depth + 1;
      queue.push(...(await childFolders(next.dir)).map((dir) => ({ dir, depth })));
    }
  }
  return { candidates, unreadable };
}

/** origin's HEAD when it names a local branch, else `main`, else `master`, else none. */
async function defaultBranchOf(
  runner: GitRunner,
  repoPath: string,
  tips: readonly BranchTip[],
): Promise<BranchName | null> {
  const local = (name: string | null): BranchName | null =>
    tips.find((tip) => tip.name === name)?.name ?? null;
  const origin = await remoteDefaultBranch(runner, repoPath, "origin");
  return (origin.ok ? local(origin.value) : null) ?? local("main") ?? local("master");
}

type RepoRead = { repo: LocalRepo; branches: LocalBranch[] };

/** One repository: its main working tree, default branch, worktrees and the branches kept. Null
 * for a bare repository, which has no branch checked out to work on. */
export async function readRepository(
  runner: GitRunner,
  path: string,
  now: Date,
  worktreesRoot: string,
): Promise<GitResult<RepoRead | null>> {
  const worktrees = await listWorktrees(runner, path);
  if (!worktrees.ok) {
    return worktrees;
  }
  const main = worktrees.value.find((entry) => entry.main);
  if (main === undefined || main.bare) {
    return { ok: true, value: null };
  }
  const repoPath = (await realPath(main.path)) ?? main.path;
  const [tips, email] = await Promise.all([
    listBranchTips(runner, repoPath),
    userEmail(runner, repoPath),
  ]);
  if (!tips.ok) {
    return tips;
  }
  if (!email.ok) {
    return email;
  }
  const defaultBranch = await defaultBranchOf(runner, repoPath, tips.value);
  const upstream =
    defaultBranch === null
      ? null
      : await resolveCommit(runner, repoPath, `refs/remotes/origin/${defaultBranch}`);
  if (upstream !== null && !upstream.ok) {
    return upstream;
  }
  const base =
    defaultBranch === null ? null : upstream?.value ? `origin/${defaultBranch}` : defaultBranch;
  const repo: LocalRepo = {
    path: repoPath,
    name: basename(repoPath),
    defaultBranch,
    base,
    worktrees: worktrees.value.map((entry) => entry.path),
  };
  if (defaultBranch === null || base === null) {
    return { ok: true, value: { repo, branches: [] } };
  }
  const since = now.getTime() - RECENT_MS;
  const mine = email.value?.toLowerCase() ?? null;
  const candidates = tips.value.filter(
    (tip) =>
      tip.name !== defaultBranch &&
      Date.parse(tip.committedAt) >= since &&
      (mine === null || tip.authorEmail.toLowerCase() === mine),
  );
  const branches: LocalBranch[] = [];
  for (const tip of candidates) {
    if (branches.length >= BRANCHES_PER_REPO) {
      break;
    }
    const ahead = await commitsAhead(
      runner,
      repoPath,
      base === defaultBranch ? `refs/heads/${base}` : `refs/remotes/${base}`,
      `refs/heads/${tip.name}`,
    );
    if (!ahead.ok) {
      return ahead;
    }
    if (ahead.value > 0) {
      branches.push({
        repo: repoPath,
        name: tip.name,
        tip: tip.tip,
        committedAt: tip.committedAt,
        ahead: ahead.value,
        checkedOutAt: worktrees.value.find((entry) => entry.branch === tip.name)?.path ?? null,
        appWorktree: branchLocation(worktreesRoot, repoPath, tip.name),
      });
    }
  }
  return { ok: true, value: { repo, branches } };
}

/** `fn` over `items`, at most `limit` at a time, answers in the items' order. */
async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  // One iterator shared by every worker, so each item is taken once.
  const entries = items.entries();
  const worker = async (): Promise<void> => {
    for (const [index, item] of entries) {
      results[index] = await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export async function scanLocalBranches(
  runner: GitRunner,
  folders: readonly string[],
  now: Date,
  worktreesRoot: string,
): Promise<LocalBranchesResponse> {
  const found = await findRepositories(folders);
  const reads = await mapLimited(found.candidates, GIT_CONCURRENCY, async (path) => {
    const read = await readRepository(runner, path, now, worktreesRoot);
    if (!read.ok) {
      console.error(`The projects scan could not read ${path}:`, read.failure);
      return null;
    }
    return read.value;
  });
  const byPath = new Map<string, RepoRead>();
  for (const read of reads) {
    if (read !== null && !byPath.has(read.repo.path)) {
      byPath.set(read.repo.path, read);
    }
  }
  const repos = [...byPath.values()];
  return {
    repos: repos.map((read) => read.repo),
    branches: repos
      .flatMap((read) => read.branches)
      .toSorted((left, right) => Date.parse(right.committedAt) - Date.parse(left.committedAt))
      .slice(0, BRANCHES_MAX),
    unreadable: found.unreadable,
    scannedAt: now.toISOString(),
  };
}

export type LocalBranchScannerDeps = {
  runner: GitRunner;
  folders: () => readonly string[];
  now: () => Date;
  /** The worktrees directory, made and resolved (`LocalBranchDeps.worktreesRoot`). */
  worktreesRoot: () => Promise<string>;
};

export type LocalBranchScanner = {
  /** The last scan while it is younger than `SCAN_MEMO_MS`, else a new one; `force` always asks. */
  scan: (force: boolean) => Promise<LocalBranchesResponse>;
  /** The last scan whatever its age, or a new one when there is none. */
  current: () => Promise<LocalBranchesResponse>;
  /** Drops the memo: the folders changed. */
  forget: () => void;
};

export function createLocalBranchScanner(deps: LocalBranchScannerDeps): LocalBranchScanner {
  let memo: { at: number; answer: Promise<LocalBranchesResponse> } | null = null;
  const scan = (force: boolean): Promise<LocalBranchesResponse> => {
    const now = deps.now();
    if (!force && memo !== null && now.getTime() - memo.at < SCAN_MEMO_MS) {
      return memo.answer;
    }
    const answer = deps
      .worktreesRoot()
      .then((root) => scanLocalBranches(deps.runner, deps.folders(), now, root));
    memo = { at: now.getTime(), answer };
    return answer;
  };
  return {
    scan,
    current: () => memo?.answer ?? scan(false),
    forget: () => {
      memo = null;
    },
  };
}
