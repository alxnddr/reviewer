import type { CommitSha } from "../../../shared/git";
import type { GitHubComparison, GitHubPullRequestInfo } from "../../../shared/github-ipc";
import type { PullRequest } from "../../../shared/pull-request";
import { PullRequestBase, type PullRequestWorktree } from "../../../shared/pull-request-ipc";
import type { Loadable } from "../stores/pull-request-facts";
import type { RefetchState } from "../stores/pull-request";
import { countLabel } from "../../../shared/plural";
import { shortSha } from "./refs";

export type PullRequestMoved = {
  sentence: string;
  fetched: boolean;
  reReview: { base: PullRequestBase } | null;
  head: CommitSha;
};

export type PullRequestMovedInput = {
  reviewedHead: CommitSha | null;
  info: Loadable<GitHubPullRequestInfo> | null;
  compare: Loadable<GitHubComparison> | null;
  worktree: PullRequestWorktree | null;
};

export function pullRequestMoved({
  reviewedHead,
  info,
  compare,
  worktree,
}: PullRequestMovedInput): PullRequestMoved | null {
  if (reviewedHead === null || info?.phase !== "loaded") {
    return null;
  }
  const facts = info.value;
  if (facts.head === reviewedHead) {
    return null;
  }
  const words = movedWords(facts.head, compare);
  if (words === null) {
    return null;
  }
  const fetched = worktree !== null && worktree.head === facts.head;
  const reReview = reReviewOffer(facts, worktree, words.older);
  return {
    sentence:
      words.pushed !== null && reReview === null && !fetched
        ? `${words.sentence} It does not cover ${words.pushed === 1 ? "it" : "them"}.`
        : words.sentence,
    fetched,
    reReview,
    head: facts.head,
  };
}

function reReviewOffer(
  facts: GitHubPullRequestInfo,
  worktree: PullRequestWorktree | null,
  older: boolean,
): PullRequestMoved["reReview"] {
  if (facts.state !== "open" || older || worktree === null || facts.base === null) {
    return null;
  }
  const base = PullRequestBase.safeParse(facts.base);
  return base.success ? { base: base.data } : null;
}

type MovedWords = { sentence: string; older: boolean; pushed: number | null };

function movedWords(
  head: CommitSha,
  compare: Loadable<GitHubComparison> | null,
): MovedWords | null {
  if (compare === null || compare.phase === "idle" || compare.phase === "loading") {
    return null;
  }
  if (compare.phase === "failed") {
    return {
      sentence: `GitHub has the pull request at ${shortSha(head)}, not at the commit this review read.`,
      older: false,
      pushed: null,
    };
  }
  const { status, aheadBy } = compare.value;
  switch (status) {
    case "ahead":
      return {
        sentence: `${countLabel(aheadBy, "commit")} ${aheadBy === 1 ? "was" : "were"} pushed after this review.`,
        older: false,
        pushed: aheadBy,
      };
    case "diverged":
      return {
        sentence: "The pull request was force-pushed after this review.",
        older: false,
        pushed: null,
      };
    case "behind":
      return {
        sentence: `GitHub has the pull request at ${shortSha(head)}, an older commit than this review read.`,
        older: true,
        pushed: null,
      };
    case "identical":
      return null;
  }
}

export type MovedProgress = "unknown" | "awaited" | "settled";

export function movedProgress({
  reviewedHead,
  info,
  compare,
}: Omit<PullRequestMovedInput, "worktree">): MovedProgress {
  if (reviewedHead === null || info?.phase === "failed") {
    return "settled";
  }
  if (info === null || info.phase !== "loaded") {
    return "unknown";
  }
  if (info.value.head === reviewedHead) {
    return "settled";
  }
  return compare === null || compare.phase === "idle" || compare.phase === "loading"
    ? "awaited"
    : "settled";
}

export function fetchWaitsFor(
  refetch: RefetchState,
  about: string,
  dialogBusy: boolean,
): string | null {
  if (refetch?.phase === "fetching" && refetch.about !== about) {
    return "Waits for the fetch of another pull request to finish.";
  }
  return dialogBusy ? "Waits for Review Pull Request… to finish what it is doing." : null;
}

export function sessionWorktree(
  worktrees: readonly PullRequestWorktree[] | null,
  repoPath: string,
  pr: PullRequest,
): PullRequestWorktree | null {
  return (
    worktrees?.find(
      (row) =>
        row.path === repoPath &&
        row.pullRequest.number === pr.number &&
        row.pullRequest.owner.toLowerCase() === pr.owner.toLowerCase() &&
        row.pullRequest.repo.toLowerCase() === pr.repo.toLowerCase(),
    ) ?? null
  );
}
