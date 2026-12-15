import { rmdir } from "node:fs/promises";
import { dirname } from "node:path";
import { ReviewRef, type GitFailure } from "../../shared/git";
import { placedWorktreeRef, pullRequestRef, type PullRequest } from "../../shared/pull-request";
import type {
  PreparedPullRequest,
  PullRequestBase,
  PullRequestFailure,
  PullRequestPrepareRequest,
  PullRequestRemoveWorktreeResponse,
  PullRequestResult,
  WorktreeChange,
} from "../../shared/pull-request-ipc";
import { resolveCommit } from "../git/ops";
import { fetchRefspecs } from "../git/remote";
import type { GitRunner } from "../git/runner";
import { deleteRef, listWorktrees, removeWorktree } from "../git/worktrees";
import { isInside, realPath } from "../paths";
import { checkoutAt, failed, fromGit, gitFailed, type PullRequestDeps } from "./checkout";
import {
  placeDetachedWorktree,
  pullRequestOfWorktree,
  registeredWorktree,
  repositoryOf,
  worktreeChanges,
  worktreeLocation,
  type Placement,
} from "./worktrees";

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
  placement: Placement,
): Promise<PullRequestResult<WorktreeChange>> {
  const placed = await placeDetachedWorktree(runner, placement);
  if (placed.ok) {
    return placed;
  }
  const { failure } = placed;
  switch (failure.code) {
    case "git":
      return gitFailed(failure.failure);
    case "worktreeLocked":
      return failed({ ...failure, checkout: placement.repoPath });
    default:
      return failed(failure);
  }
}

type PrepareTarget = Omit<PullRequestPrepareRequest, "operation">;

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

  const fetched = await fetchRefspecs(deps.runner, {
    repoPath,
    remote,
    refspecs: [
      `+refs/pull/${pr.number}/head:${ref}`,
      `+refs/heads/${base}:refs/remotes/${remote}/${base}`,
    ],
    ...(signal === undefined ? {} : { signal }),
  });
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
  const placed = await placeWorktree(deps.runner, {
    repoPath,
    path,
    target: ref,
    head: head.value,
    placedRef: placedWorktreeRef(pr),
  });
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
