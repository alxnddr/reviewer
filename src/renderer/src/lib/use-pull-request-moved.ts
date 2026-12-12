import { useEffect } from "react";
import type { CommitSha } from "../../../shared/git";
import type { PullRequest } from "../../../shared/pull-request";
import type { PullRequestWorktree } from "../../../shared/pull-request-ipc";
import { usePullRequestStore } from "../stores/pull-request";
import { compareKey, factsKey, usePullRequestFactsStore } from "../stores/pull-request-facts";
import {
  movedProgress,
  pullRequestMoved,
  sessionWorktree,
  type MovedProgress,
  type PullRequestMoved,
} from "./pull-request-moved";

/** The overview's "the pull request moved" line for the open review, asking what it needs the
 * first time it is needed and only then: GitHub's compare of the reviewed commit with the head,
 * once per pair (`loadCompare`), and the list of Review Pull Request…'s worktrees, once, if
 * nothing has listed them yet — both only when GitHub's head is not the reviewed commit, so a
 * review read at its own head costs neither. The decision is `pullRequestMoved`'s. */
export function usePullRequestMoved(
  pr: PullRequest | null,
  reviewedHead: CommitSha | null,
  repoPath: string | null,
): {
  moved: PullRequestMoved | null;
  worktree: PullRequestWorktree | null;
  progress: MovedProgress;
} {
  const info = usePullRequestFactsStore((state) =>
    pr === null ? null : (state.facts[factsKey(pr)]?.info ?? null),
  );
  const head = info?.phase === "loaded" ? info.value.head : null;
  const asks = pr !== null && reviewedHead !== null && head !== null && head !== reviewedHead;
  const compare = usePullRequestFactsStore((state) =>
    asks ? (state.compares[compareKey(pr, reviewedHead, head)] ?? null) : null,
  );
  const loadCompare = usePullRequestFactsStore((state) => state.loadCompare);
  const worktrees = usePullRequestStore((state) => state.worktrees);
  const refreshWorktrees = usePullRequestStore((state) => state.refreshWorktrees);

  useEffect(() => {
    if (asks) {
      void loadCompare(pr, reviewedHead, head);
    }
  }, [asks, pr, reviewedHead, head, loadCompare]);

  const listed = worktrees.phase !== "idle";
  useEffect(() => {
    if (asks && !listed) {
      void refreshWorktrees();
    }
  }, [asks, listed, refreshWorktrees]);

  if (pr === null || repoPath === null) {
    return { moved: null, worktree: null, progress: "settled" };
  }
  const worktree = sessionWorktree(
    worktrees.phase === "idle" ? null : worktrees.rows,
    repoPath,
    pr,
  );
  return {
    moved: pullRequestMoved({ reviewedHead, info, compare, worktree }),
    worktree,
    progress: movedProgress({ reviewedHead, info, compare }),
  };
}
