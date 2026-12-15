import { mkdir, readdir } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import type { CommitSha, GitFailure, GitResult, RepoInfo } from "../../shared/git";
import {
  GitHubPullRequest,
  GITHUB_HOST,
  PULL_REQUEST_REF_NAMESPACE,
  type PullRequest,
} from "../../shared/pull-request";
import type {
  PullRequestWorktree,
  WorktreeChange,
  WorktreeChanges,
} from "../../shared/pull-request-ipc";
import {
  addDetachedWorktree,
  hasUncommittedChanges,
  hasUnreachableCommits,
  listWorktrees,
  removeWorktree,
  switchDetached,
  updateRef,
  type WorktreeEntry,
} from "../git/worktrees";
import { validateRepo } from "../git/ops";
import type { GitRunner } from "../git/runner";
import { isInside, pathExists, realPath } from "../paths";

export function worktreeLocation(root: string, pr: PullRequest): string {
  const path = locationOf(root, pr);
  if (!isInside(root, path) || relative(root, path).split(sep).length !== 2) {
    throw new Error(`Refusing a worktree path outside ${root}: ${path}`);
  }
  return path;
}

function locationOf(root: string, pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return join(root, pr.owner.toLowerCase(), `${pr.repo.toLowerCase()}-${pr.number}`);
  }
}

export function pullRequestOfWorktree(root: string, path: string): GitHubPullRequest | null {
  if (!isInside(root, path)) {
    return null;
  }
  const segments = relative(root, path).split(sep);
  const [owner, leaf] = segments;
  const match = leaf === undefined ? null : /^(.+)-(\d+)$/u.exec(leaf);
  if (segments.length !== 2 || match === null) {
    return null;
  }
  const parsed = GitHubPullRequest.safeParse({
    host: GITHUB_HOST,
    owner,
    repo: match[1],
    number: Number(match[2]),
  });
  return parsed.success ? parsed.data : null;
}

export async function worktreePullRequest(dir: string, path: string): Promise<PullRequest | null> {
  const root = await realPath(dir);
  if (root === null) {
    return null;
  }
  return pullRequestOfWorktree(root, (await realPath(path)) ?? path);
}

export async function repositoryOf(runner: GitRunner, path: string): Promise<GitResult<RepoInfo>> {
  const worktrees = await listWorktrees(runner, path);
  if (!worktrees.ok) {
    return worktrees;
  }
  const main = worktrees.value.find((entry) => entry.main);
  if (main === undefined) {
    return validateRepo(runner, path);
  }
  return main.bare
    ? { ok: true, value: { path: main.path, name: basename(main.path) } }
    : validateRepo(runner, main.path);
}

export function registeredWorktree(
  entries: readonly WorktreeEntry[],
  path: string,
): WorktreeEntry | undefined {
  return entries.find((entry) => !entry.main && entry.path === path);
}

export async function worktreeChanges(
  runner: GitRunner,
  path: string,
): Promise<GitResult<WorktreeChanges>> {
  const uncommitted = await hasUncommittedChanges(runner, path);
  if (!uncommitted.ok) {
    return uncommitted;
  }
  if (uncommitted.value) {
    return { ok: true, value: "uncommitted" };
  }
  const commits = await hasUnreachableCommits(runner, path, PULL_REQUEST_REF_NAMESPACE);
  if (!commits.ok) {
    return commits;
  }
  return { ok: true, value: commits.value ? "commits" : "none" };
}

async function subdirectories(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => join(dir, entry.name))
      .toSorted();
  } catch {
    return [];
  }
}

export async function listPullRequestWorktrees(
  runner: GitRunner,
  root: string,
): Promise<PullRequestWorktree[]> {
  const rows: PullRequestWorktree[] = [];
  for (const ownerDir of await subdirectories(root)) {
    for (const path of await subdirectories(ownerDir)) {
      const pullRequest = pullRequestOfWorktree(root, path);
      if (pullRequest === null) {
        continue;
      }
      const unknown: PullRequestWorktree = {
        path,
        pullRequest,
        checkout: null,
        head: null,
        changes: "none",
        branch: null,
        locked: null,
      };
      if ((await realPath(path)) !== path) {
        rows.push(unknown);
        continue;
      }
      const repository = await repositoryOf(runner, path);
      const worktrees = repository.ok ? await listWorktrees(runner, repository.value.path) : null;
      const own = worktrees?.ok === true ? registeredWorktree(worktrees.value, path) : undefined;
      if (!repository.ok || own === undefined) {
        rows.push(unknown);
        continue;
      }
      if (own.locked !== null) {
        rows.push({
          ...unknown,
          checkout: repository.value.path,
          head: own.head,
          locked: own.locked,
        });
        continue;
      }
      const changes = await worktreeChanges(runner, path);
      rows.push({
        path,
        pullRequest,
        checkout: repository.value.path,
        head: own.head,
        changes: changes.ok ? changes.value : "uncommitted",
        branch: own.branch,
        locked: null,
      });
    }
  }
  return rows;
}

export type PlacementFailure =
  | { code: "worktreeLocked"; path: string; reason: string }
  | { code: "worktreeOnBranch"; path: string; branch: string }
  | { code: "worktreeDirty"; path: string; reason: Exclude<WorktreeChanges, "none"> }
  | { code: "worktreePathTaken"; path: string }
  | { code: "git"; failure: GitFailure };

export type Placement = {
  repoPath: string;
  path: string;
  target: string;
  head: CommitSha;
  placedRef: string;
};

type PlacementResult =
  | { ok: true; value: WorktreeChange }
  | { ok: false; failure: PlacementFailure };

function gitPlacementFailure(failure: GitFailure): PlacementResult {
  return { ok: false, failure: { code: "git", failure } };
}

async function moveWorktree(
  runner: GitRunner,
  registered: WorktreeEntry,
  placement: Placement,
): Promise<PlacementResult> {
  const { path } = placement;
  if (registered.head === placement.head) {
    return { ok: true, value: "current" };
  }
  if (registered.branch !== null) {
    return { ok: false, failure: { code: "worktreeOnBranch", path, branch: registered.branch } };
  }
  const changes = await worktreeChanges(runner, path);
  if (!changes.ok) {
    return gitPlacementFailure(changes.failure);
  }
  if (changes.value !== "none") {
    return { ok: false, failure: { code: "worktreeDirty", path, reason: changes.value } };
  }
  const moved = await switchDetached(runner, path, placement.target);
  return moved.ok ? { ok: true, value: "moved" } : gitPlacementFailure(moved.failure);
}

async function addWorktree(
  runner: GitRunner,
  registered: WorktreeEntry | undefined,
  placement: Placement,
): Promise<PlacementResult> {
  const { repoPath, path } = placement;
  if (registered !== undefined) {
    const cleared = await removeWorktree(runner, repoPath, path);
    if (!cleared.ok) {
      return gitPlacementFailure(cleared.failure);
    }
  }
  await mkdir(dirname(path), { recursive: true });
  const added = await addDetachedWorktree(runner, repoPath, path, placement.target);
  return added.ok ? { ok: true, value: "created" } : gitPlacementFailure(added.failure);
}

async function placeOrMove(runner: GitRunner, placement: Placement): Promise<PlacementResult> {
  const { path } = placement;
  const worktrees = await listWorktrees(runner, placement.repoPath);
  if (!worktrees.ok) {
    return gitPlacementFailure(worktrees.failure);
  }
  const registered = registeredWorktree(worktrees.value, path);
  const present = await pathExists(path);
  if (registered?.locked != null) {
    return { ok: false, failure: { code: "worktreeLocked", path, reason: registered.locked } };
  }
  if (registered !== undefined && present && (await realPath(path)) === path) {
    return moveWorktree(runner, registered, placement);
  }
  if (present) {
    return { ok: false, failure: { code: "worktreePathTaken", path } };
  }
  return addWorktree(runner, registered, placement);
}

export async function placeDetachedWorktree(
  runner: GitRunner,
  placement: Placement,
): Promise<PlacementResult> {
  const placed = await placeOrMove(runner, placement);
  if (!placed.ok) {
    return placed;
  }
  const recorded = await updateRef(runner, placement.repoPath, placement.placedRef, placement.head);
  if (!recorded.ok) {
    console.error(`The placed ref for ${placement.path} could not be written:`, recorded.failure);
  }
  return placed;
}
