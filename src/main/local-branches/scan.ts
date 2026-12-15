import { lstat, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { BranchName, GitResult } from "../../shared/git";
import type {
  LocalBranch,
  LocalBranchesResponse,
  LocalRepo,
} from "../../shared/local-branches-ipc";
import { commitsAhead, listBranchTips, type BranchTip } from "../git/branch-tips";
import { originHead, pickDefaultBranch, resolveCommit, userEmail } from "../git/ops";
import { listWorktrees, type WorktreeEntry } from "../git/worktrees";
import type { GitRunner } from "../git/runner";
import { realPath } from "../paths";
import { branchLocation } from "./locations";

const SCAN_DEPTH = 3;
const MAX_DIRECTORIES = 2000;
const MAX_REPOS = 100;
const BRANCHES_PER_REPO = 5;
const BRANCHES_MAX = 40;
const RECENT_MS = 30 * 24 * 60 * 60 * 1000;
const GIT_CONCURRENCY = 4;
const SCAN_MEMO_MS = 60_000;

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

async function findRepositories(folders: readonly string[]): Promise<FoundRepos> {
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

type RepoRead = { repo: LocalRepo; branches: LocalBranch[] };

type BranchScan = {
  runner: GitRunner;
  repoPath: string;
  defaultBranch: BranchName;
  base: string;
  worktrees: readonly WorktreeEntry[];
  worktreesRoot: string;
};

async function upstreamBase(
  runner: GitRunner,
  repoPath: string,
  defaultBranch: BranchName,
): Promise<GitResult<string>> {
  const upstream = await resolveCommit(runner, repoPath, `refs/remotes/origin/${defaultBranch}`);
  if (!upstream.ok) {
    return upstream;
  }
  return { ok: true, value: upstream.value === null ? defaultBranch : `origin/${defaultBranch}` };
}

function recentTips(
  tips: readonly BranchTip[],
  scan: BranchScan,
  now: Date,
  email: string | null,
): BranchTip[] {
  const since = now.getTime() - RECENT_MS;
  const mine = email?.toLowerCase() ?? null;
  return tips.filter(
    (tip) =>
      tip.name !== scan.defaultBranch &&
      Date.parse(tip.committedAt) >= since &&
      (mine === null || tip.authorEmail.toLowerCase() === mine),
  );
}

async function branchesAhead(
  scan: BranchScan,
  candidates: readonly BranchTip[],
): Promise<GitResult<LocalBranch[]>> {
  const { runner, repoPath, base, defaultBranch } = scan;
  const baseRef = base === defaultBranch ? `refs/heads/${base}` : `refs/remotes/${base}`;
  const branches: LocalBranch[] = [];
  for (const tip of candidates) {
    if (branches.length >= BRANCHES_PER_REPO) {
      break;
    }
    const ahead = await commitsAhead(runner, repoPath, baseRef, `refs/heads/${tip.name}`);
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
        checkedOutAt: scan.worktrees.find((entry) => entry.branch === tip.name)?.path ?? null,
        appWorktree: branchLocation(scan.worktreesRoot, repoPath, tip.name),
      });
    }
  }
  return { ok: true, value: branches };
}

async function readRepository(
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
  const names = tips.value.map((tip) => tip.name);
  const defaultBranch = pickDefaultBranch(names, await originHead(runner, repoPath));
  const base = defaultBranch === null ? null : await upstreamBase(runner, repoPath, defaultBranch);
  if (base?.ok === false) {
    return base;
  }
  const repo: LocalRepo = {
    path: repoPath,
    name: basename(repoPath),
    defaultBranch,
    base: base?.value ?? null,
    worktrees: worktrees.value.map((entry) => entry.path),
  };
  if (defaultBranch === null || base === null) {
    return { ok: true, value: { repo, branches: [] } };
  }
  const scan = {
    runner,
    repoPath,
    defaultBranch,
    base: base.value,
    worktrees: worktrees.value,
    worktreesRoot,
  };
  const branches = await branchesAhead(scan, recentTips(tips.value, scan, now, email.value));
  return branches.ok ? { ok: true, value: { repo, branches: branches.value } } : branches;
}

async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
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

type LocalBranchScannerDeps = {
  runner: GitRunner;
  folders: () => readonly string[];
  now: () => Date;
  worktreesRoot: () => Promise<string>;
};

export type LocalBranchScanner = {
  scan: (force: boolean) => Promise<LocalBranchesResponse>;
  current: () => Promise<LocalBranchesResponse>;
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
