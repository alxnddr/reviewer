import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { composeBranchHistory } from "../../shared/branch-history";
import type { BranchName, CommitSha, GitFailure } from "../../shared/git";
import type {
  LocalPrepareFailure,
  LocalPrepareResponse,
  LocalRepo,
} from "../../shared/local-branches-ipc";
import type { EarlierReviews } from "../../shared/pull-request-history";
import {
  addDetachedWorktree,
  commitsAhead,
  listWorktrees,
  removeWorktree,
  resolveCommit,
  switchDetached,
  updateRef,
  verifyAncestry,
} from "../git/ops";
import type { GitRunner } from "../git/runner";
import { earlierReview, writeInside, type HistoryDeps } from "../pull-request/history";
import {
  pathExists,
  realPath,
  registeredWorktree,
  worktreeChanges,
} from "../pull-request/worktrees";
import {
  BRANCH_LOCATION_LEVELS,
  branchHistoryLocation,
  branchLocation,
  placedBranchRef,
} from "./locations";
import type { LocalBranchScanner } from "./scan";

export type LocalBranchDeps = {
  runner: GitRunner;
  scanner: Pick<LocalBranchScanner, "current">;
  worktreesRoot: () => Promise<string>;
  history: Pick<HistoryDeps, "historyRoot" | "listReviews" | "progress" | "openReviews" | "now">;
};

type Result<T> = { ok: true; value: T } | { ok: false; failure: LocalPrepareFailure };

function failed<T>(failure: LocalPrepareFailure): Result<T> {
  return { ok: false, failure };
}

function gitFailed<T>(failure: GitFailure): Result<T> {
  return failed({ code: "git", failure });
}

type ResolvedBranch = {
  repo: LocalRepo;
  base: BranchName;
  branch: BranchName;
  tip: CommitSha;
  checkedOutAt: string | null;
  appWorktree: string;
};

async function resolveBranch(
  deps: LocalBranchDeps,
  repoPath: string,
  branch: BranchName,
): Promise<Result<ResolvedBranch>> {
  const scan = await deps.scanner.current();
  const repo = scan.repos.find((found) => found.path === repoPath);
  if (repo === undefined) {
    return failed({ code: "notScanned" });
  }
  if (repo.base === null) {
    return failed({ code: "noDefaultBranch" });
  }
  const tip = await resolveCommit(deps.runner, repo.path, `refs/heads/${branch}`);
  if (!tip.ok) {
    return gitFailed(tip.failure);
  }
  if (tip.value === null) {
    return failed({ code: "noSuchBranch" });
  }
  const worktrees = await listWorktrees(deps.runner, repo.path);
  if (!worktrees.ok) {
    return gitFailed(worktrees.failure);
  }
  const checkedOut = worktrees.value.find(
    (entry) => entry.branch === branch && !entry.bare && !entry.prunable,
  );
  return {
    ok: true,
    value: {
      repo,
      base: repo.base,
      branch,
      tip: tip.value,
      checkedOutAt: checkedOut?.path ?? null,
      appWorktree: branchLocation(await deps.worktreesRoot(), repo.path, branch),
    },
  };
}

async function placeWorktree(runner: GitRunner, resolved: ResolvedBranch): Promise<Result<void>> {
  const { repo, appWorktree: path, tip } = resolved;
  const worktrees = await listWorktrees(runner, repo.path);
  if (!worktrees.ok) {
    return gitFailed(worktrees.failure);
  }
  const registered = registeredWorktree(worktrees.value, path);
  const present = await pathExists(path);
  if (registered !== undefined && registered.locked !== null) {
    return failed({ code: "worktreeLocked", path, reason: registered.locked });
  } else if (registered !== undefined && present && (await realPath(path)) === path) {
    if (registered.head !== tip) {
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
      const moved = await switchDetached(runner, path, tip);
      if (!moved.ok) {
        return gitFailed(moved.failure);
      }
    }
  } else if (present) {
    return failed({ code: "worktreePathTaken", path });
  } else {
    if (registered !== undefined) {
      const cleared = await removeWorktree(runner, repo.path, path);
      if (!cleared.ok) {
        return gitFailed(cleared.failure);
      }
    }
    await mkdir(dirname(path), { recursive: true });
    const added = await addDetachedWorktree(runner, repo.path, path, tip);
    if (!added.ok) {
      return gitFailed(added.failure);
    }
  }
  const placed = await updateRef(
    runner,
    repo.path,
    placedBranchRef(repo.path, resolved.branch),
    tip,
  );
  if (!placed.ok) {
    console.error(`The placed ref for ${path} could not be written:`, placed.failure);
  }
  return { ok: true, value: undefined };
}

export async function locateBranchCheckout(
  deps: LocalBranchDeps,
  repoPath: string,
  branch: BranchName,
): Promise<string | null> {
  const resolved = await resolveBranch(deps, repoPath, branch);
  if (!resolved.ok) {
    return null;
  }
  const { checkedOutAt, appWorktree, repo } = resolved.value;
  if (checkedOutAt !== null) {
    return checkedOutAt;
  }
  const worktrees = await listWorktrees(deps.runner, repo.path);
  const registered = worktrees.ok ? registeredWorktree(worktrees.value, appWorktree) : undefined;
  return registered !== undefined && (await realPath(appWorktree)) === appWorktree
    ? appWorktree
    : null;
}

async function commitsSince(
  runner: GitRunner,
  resolved: ResolvedBranch,
  since: CommitSha | null,
): Promise<number | null> {
  if (since === null) {
    return null;
  }
  const head = `refs/heads/${resolved.branch}`;
  const ancestor = await verifyAncestry(runner, resolved.repo.path, since, head);
  if (!ancestor.ok) {
    return null;
  }
  const count = await commitsAhead(runner, resolved.repo.path, since, head);
  return count.ok ? count.value : null;
}

async function earlierReviewsOf(
  deps: LocalBranchDeps,
  resolved: ResolvedBranch,
): Promise<EarlierReviews> {
  const listed = await deps.history.listReviews();
  if (listed.unreadable) {
    return { kind: "unreadable" };
  }
  const places = new Set(
    await Promise.all(
      [...resolved.repo.worktrees, resolved.appWorktree].map(
        async (path) => (await realPath(path)) ?? path,
      ),
    ),
  );
  const reviews = await Promise.all(
    listed.reviews.map(async (review) => {
      const summary = review.summary;
      if (summary === null || summary.head !== resolved.branch) {
        return null;
      }
      const place = (await realPath(summary.repoPath)) ?? summary.repoPath;
      return places.has(place) ? earlierReview(deps.history, review) : null;
    }),
  );
  return { kind: "read", reviews: reviews.filter((review) => review !== null) };
}

async function writeBranchHistory(
  deps: LocalBranchDeps,
  resolved: ResolvedBranch,
): Promise<string | null> {
  try {
    const earlier = await earlierReviewsOf(deps, resolved);
    const newest =
      earlier.kind === "read"
        ? (earlier.reviews
            .filter((review) => review.artifact.reviewedHead !== undefined)
            .toSorted((left, right) => right.writtenAt.localeCompare(left.writtenAt))[0]?.artifact
            .reviewedHead ?? null)
        : null;
    const text = composeBranchHistory({
      repoPath: resolved.repo.path,
      repoName: resolved.repo.name,
      branch: resolved.branch,
      earlier,
      commitsSince: await commitsSince(deps.runner, resolved, newest),
      now: deps.history.now().toISOString(),
    });
    const root = await deps.history.historyRoot();
    const path = branchHistoryLocation(root, resolved.repo.path, resolved.branch);
    await writeInside(root, path, text, BRANCH_LOCATION_LEVELS - 1);
    return path;
  } catch (error) {
    console.error("A branch's history could not be written:", error);
    return null;
  }
}

export async function prepareLocalBranch(
  deps: LocalBranchDeps,
  repoPath: string,
  branch: BranchName,
): Promise<LocalPrepareResponse> {
  const resolved = await resolveBranch(deps, repoPath, branch);
  if (!resolved.ok) {
    return resolved;
  }
  const { checkedOutAt, appWorktree } = resolved.value;
  if (checkedOutAt === null) {
    const placed = await placeWorktree(deps.runner, resolved.value);
    if (!placed.ok) {
      return placed;
    }
  }
  return {
    ok: true,
    value: {
      checkout: checkedOutAt ?? appWorktree,
      head: resolved.value.tip,
      base: resolved.value.base,
      history: await writeBranchHistory(deps, resolved.value),
    },
  };
}
