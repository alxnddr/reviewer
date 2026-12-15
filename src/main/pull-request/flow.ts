import { mkdir, rm, rmdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ReviewRef, type CommitSha, type GitFailure, type RepoInfo } from "../../shared/git";
import {
  isPullRequestRepo,
  parseGitHubRemote,
  pullRequestCloneUrl,
  sshAliasOf,
  placedWorktreeRef,
  pullRequestRef,
  type PullRequest,
} from "../../shared/pull-request";
import type {
  BaseSuggestion,
  PreparedPullRequest,
  PullRequestBase,
  PullRequestCheckout,
  PullRequestFailure,
  PullRequestLocateResponse,
  PullRequestPrepareRequest,
  PullRequestRemoveWorktreeResponse,
  PullRequestResult,
  RemoteName,
  WorktreeChange,
} from "../../shared/pull-request-ipc";
import {
  addDetachedWorktree,
  clonePartial,
  defaultBranch,
  deleteRef,
  fetchRefspecs,
  listRemotes,
  listWorktrees,
  remoteDefaultBranch,
  removeWorktree,
  resolveCommit,
  switchDetached,
  updateRef,
} from "../git/ops";
import type { GitRunner } from "../git/runner";
import type { SshHosts } from "../../shared/node/ssh-host";
import type { CheckoutMemory } from "./checkouts";
import {
  isInside,
  pathExists,
  pullRequestOfWorktree,
  realPath,
  registeredWorktree,
  repositoryOf,
  worktreeChanges,
  worktreeLocation,
} from "./worktrees";

export type PullRequestDeps = {
  runner: GitRunner;
  knownRepoPaths: () => Promise<readonly string[]>;
  openRepoPaths: () => readonly string[];
  checkouts: CheckoutMemory;
  worktreesRoot: () => Promise<string>;
  sshHosts: (aliases: readonly string[]) => Promise<SshHosts>;
};

type MatchDeps = Pick<PullRequestDeps, "runner" | "sshHosts">;

function fromGit(failure: GitFailure): PullRequestFailure {
  return failure.code === "cancelled" ? { code: "cancelled" } : { code: "git", failure };
}

function gitFailed<T>(failure: GitFailure): PullRequestResult<T> {
  return { ok: false, failure: fromGit(failure) };
}

function failed<T>(failure: PullRequestFailure): PullRequestResult<T> {
  return { ok: false, failure };
}

function remoteRank(name: string): number {
  return name === "origin" ? 0 : name === "upstream" ? 1 : 2;
}

type MatchedCheckout = { repo: RepoInfo; remotes: RemoteName[] };

async function matchIn(
  deps: MatchDeps,
  repo: RepoInfo,
  pr: PullRequest,
): Promise<PullRequestResult<MatchedCheckout>> {
  const remotes = await listRemotes(deps.runner, repo.path);
  if (!remotes.ok) {
    return gitFailed(remotes.failure);
  }
  const urls = remotes.value.flatMap((remote) => remote.urls);
  const hosts = await deps.sshHosts(urls.flatMap((url) => sshAliasOf(url) ?? []));
  const names = remotes.value
    .filter((remote) =>
      remote.urls.some((url) => {
        const parsed = parseGitHubRemote(url, hosts);
        return parsed.ok && isPullRequestRepo(pr, parsed.repo);
      }),
    )
    .map((remote) => remote.name)
    .toSorted((a, b) => remoteRank(a) - remoteRank(b) || a.localeCompare(b));
  return names.length === 0
    ? failed({ code: "noMatchingRemote", repo: repo.path })
    : { ok: true, value: { repo, remotes: names } };
}

async function checkoutAt(
  deps: MatchDeps,
  pr: PullRequest,
  path: string,
): Promise<PullRequestResult<MatchedCheckout>> {
  const repo = await repositoryOf(deps.runner, path);
  return repo.ok ? matchIn(deps, repo.value, pr) : gitFailed(repo.failure);
}

async function suggestBase(
  runner: GitRunner,
  checkout: PullRequestCheckout,
): Promise<BaseSuggestion | null> {
  const remoteHead = await remoteDefaultBranch(runner, checkout.repo.path, checkout.remote);
  if (remoteHead.ok && remoteHead.value !== null) {
    return { name: remoteHead.value, from: "remoteHead" };
  }
  const local = await defaultBranch(runner, checkout.repo.path);
  return local.ok && local.value !== null ? { name: local.value, from: "localDefault" } : null;
}

async function found(
  runner: GitRunner,
  matched: MatchedCheckout,
): Promise<PullRequestLocateResponse> {
  const remote = matched.remotes[0];
  if (remote === undefined) {
    return gitFailed({ code: "unexpected" });
  }
  const checkout: PullRequestCheckout = { repo: matched.repo, remote };
  return {
    ok: true,
    value: { kind: "found", checkout, base: await suggestBase(runner, checkout) },
  };
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function memoryIsWrong(failure: PullRequestFailure, remembered: string): Promise<boolean> {
  if (failure.code === "noMatchingRemote") {
    return true;
  }
  return (
    failure.code === "git" && failure.failure.code === "notARepo" && (await isDirectory(remembered))
  );
}

export async function locateCheckout(
  deps: PullRequestDeps,
  pr: PullRequest,
): Promise<PullRequestLocateResponse> {
  const remembered = deps.checkouts.get(pr);
  if (remembered !== null) {
    const checkout = await checkoutAt(deps, pr, remembered);
    if (checkout.ok) {
      return found(deps.runner, checkout.value);
    }
    if (await memoryIsWrong(checkout.failure, remembered)) {
      deps.checkouts.forget(pr);
    }
  }

  const tried = new Set<string>();
  for (const path of await deps.knownRepoPaths()) {
    const repo = await repositoryOf(deps.runner, path);
    if (!repo.ok || tried.has(repo.value.path)) {
      continue;
    }
    tried.add(repo.value.path);
    const matched = await matchIn(deps, repo.value, pr);
    if (matched.ok) {
      return found(deps.runner, matched.value);
    }
  }
  return { ok: true, value: { kind: "notFound" } };
}

export async function adoptCheckout(
  deps: PullRequestDeps,
  pr: PullRequest,
  picked: string,
): Promise<PullRequestLocateResponse> {
  const checkout = await checkoutAt(deps, pr, picked);
  if (!checkout.ok) {
    return checkout;
  }
  deps.checkouts.remember(pr, checkout.value.repo.path);
  return found(deps.runner, checkout.value);
}

function cloneTarget(parentDir: string, pr: PullRequest): string {
  return join(parentDir, pr.repo);
}

export function cloneQueueKey(parentDir: string, pr: PullRequest): string {
  return `clone:${cloneTarget(parentDir, pr).toLowerCase()}`;
}

export async function cloneCheckout(
  deps: PullRequestDeps,
  pr: PullRequest,
  parentDir: string,
  signal?: AbortSignal,
): Promise<PullRequestLocateResponse> {
  const target = cloneTarget(parentDir, pr);
  if (await pathExists(target)) {
    return failed({ code: "cloneTargetExists", path: target });
  }
  const cloned = await clonePartial(
    deps.runner,
    parentDir,
    pullRequestCloneUrl(pr),
    pr.repo,
    signal,
  );
  if (!cloned.ok) {
    await rm(target, { recursive: true, force: true }).catch((error: unknown) => {
      console.error(`A failed clone's directory could not be removed: ${target}`, error);
    });
    return gitFailed(cloned.failure);
  }
  return adoptCheckout(deps, pr, cloned.value.path);
}

function fetchFailure(
  failure: GitFailure,
  pr: PullRequest,
  base: PullRequestBase,
): PullRequestFailure {
  if (failure.code === "remoteRefMissing") {
    if (failure.ref === `refs/pull/${pr.number}/head`) {
      return { code: "prNotFound" };
    }
    if (failure.ref === `refs/heads/${base}`) {
      return { code: "baseNotFound", base };
    }
  }
  return fromGit(failure);
}

async function placeWorktree(
  runner: GitRunner,
  repoPath: string,
  pr: PullRequest,
  path: string,
  head: CommitSha,
): Promise<PullRequestResult<WorktreeChange>> {
  const ref = pullRequestRef(pr);
  const worktrees = await listWorktrees(runner, repoPath);
  if (!worktrees.ok) {
    return gitFailed(worktrees.failure);
  }
  const registered = registeredWorktree(worktrees.value, path);
  const present = await pathExists(path);
  const real = present ? await realPath(path) : null;

  let change: WorktreeChange;
  if (registered !== undefined && registered.locked !== null) {
    return failed({ code: "worktreeLocked", path, checkout: repoPath, reason: registered.locked });
  } else if (registered !== undefined && present && real === path) {
    if (registered.head === head) {
      change = "current";
    } else {
      if (registered.branch !== null) {
        return failed({ code: "worktreeOnBranch", path, branch: registered.branch });
      }
      const changes = await worktreeChanges(runner, path);
      if (!changes.ok) {
        return gitFailed(changes.failure);
      }
      if (changes.value !== "none") {
        return failed({ code: "worktreeDirty", path, reason: changes.value });
      }
      const moved = await switchDetached(runner, path, ref);
      if (!moved.ok) {
        return gitFailed(moved.failure);
      }
      change = "moved";
    }
  } else if (present) {
    return failed({ code: "worktreePathTaken", path });
  } else {
    if (registered !== undefined) {
      const cleared = await removeWorktree(runner, repoPath, path);
      if (!cleared.ok) {
        return gitFailed(cleared.failure);
      }
    }
    await mkdir(dirname(path), { recursive: true });
    const added = await addDetachedWorktree(runner, repoPath, path, ref);
    if (!added.ok) {
      return gitFailed(added.failure);
    }
    change = "created";
  }
  const placed = await updateRef(runner, repoPath, placedWorktreeRef(pr), head);
  if (!placed.ok) {
    console.error(
      `The placed ref for ${path} could not be written; the next run that finds it current writes it:`,
      placed.failure,
    );
  }
  return { ok: true, value: change };
}

export type PrepareTarget = Omit<PullRequestPrepareRequest, "operation">;

export async function preparePullRequest(
  deps: PullRequestDeps,
  request: PrepareTarget,
  signal?: AbortSignal,
): Promise<PullRequestResult<PreparedPullRequest>> {
  const { pullRequest: pr, base } = request;
  const checkout = await checkoutAt(deps, pr, request.checkout.repoPath);
  if (!checkout.ok) {
    return checkout;
  }
  const remote = request.checkout.remote;
  if (!checkout.value.remotes.includes(remote)) {
    return failed({ code: "noMatchingRemote", repo: checkout.value.repo.path });
  }
  const repoPath = checkout.value.repo.path;
  const ref = pullRequestRef(pr);

  const fetched = await fetchRefspecs(
    deps.runner,
    repoPath,
    remote,
    [`+refs/pull/${pr.number}/head:${ref}`, `+refs/heads/${base}:refs/remotes/${remote}/${base}`],
    signal,
  );
  if (!fetched.ok) {
    return failed(fetchFailure(fetched.failure, pr, base));
  }
  const head = await resolveCommit(deps.runner, repoPath, ref);
  if (!head.ok) {
    return gitFailed(head.failure);
  }
  if (head.value === null) {
    return gitFailed({ code: "unexpected" });
  }

  const path = worktreeLocation(await deps.worktreesRoot(), pr);
  const placed = await placeWorktree(deps.runner, repoPath, pr, path, head.value);
  if (!placed.ok) {
    return placed;
  }
  const baseRef = ReviewRef.safeParse(`${remote}/${base}`);
  if (!baseRef.success) {
    return gitFailed({ code: "unexpected" });
  }
  return {
    ok: true,
    value: { worktree: path, head: head.value, base: baseRef.data, change: placed.value },
  };
}

export async function removePullRequestWorktree(
  deps: PullRequestDeps,
  path: string,
): Promise<PullRequestRemoveWorktreeResponse> {
  const root = await deps.worktreesRoot();
  if (pullRequestOfWorktree(root, path) === null || (await realPath(path)) !== path) {
    return failed({ code: "notAWorktree", path });
  }
  if (deps.openRepoPaths().some((open) => open === path || isInside(path, open))) {
    return failed({ code: "worktreeOpen", path });
  }
  const repo = await repositoryOf(deps.runner, path);
  if (!repo.ok || repo.value.path === path) {
    return failed({ code: "notAWorktree", path });
  }
  const worktrees = await listWorktrees(deps.runner, repo.value.path);
  const registered = worktrees.ok ? registeredWorktree(worktrees.value, path) : undefined;
  if (registered === undefined) {
    return failed({ code: "notAWorktree", path });
  }
  if (registered.locked !== null) {
    return failed({
      code: "worktreeLocked",
      path,
      checkout: repo.value.path,
      reason: registered.locked,
    });
  }
  const changes = await worktreeChanges(deps.runner, path);
  if (!changes.ok) {
    return gitFailed(changes.failure);
  }
  if (changes.value !== "none") {
    return failed({ code: "worktreeDirty", path, reason: changes.value });
  }
  const removed = await removeWorktree(deps.runner, repo.value.path, path);
  if (!removed.ok) {
    return gitFailed(removed.failure);
  }
  if (removed.value === "dirty") {
    return failed({ code: "worktreeDirty", path, reason: "uncommitted" });
  }
  const pullRequest = pullRequestOfWorktree(root, path);
  if (pullRequest !== null) {
    await deleteRef(deps.runner, repo.value.path, placedWorktreeRef(pullRequest));
  }
  await rmdir(dirname(path)).catch(() => {});
  return { ok: true, value: { path } };
}

export function readPullRequestHead(
  runner: GitRunner,
  repoPath: string,
  pr: PullRequest,
): ReturnType<typeof resolveCommit> {
  return resolveCommit(runner, repoPath, pullRequestRef(pr));
}
