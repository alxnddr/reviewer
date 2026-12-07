import type { CommitSha } from "../../../shared/git";
import type { GitHubComparison, GitHubPullRequestInfo } from "../../../shared/github-ipc";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import { PullRequestBase, type PullRequestWorktree } from "../../../shared/pull-request-ipc";
import type { Loadable } from "../stores/pull-request-facts";
import type { RefetchState } from "../stores/pull-request";
import { countLabel } from "../../../shared/plural";
import { expandPrompt } from "./pull-request-prompt";
import { shortSha } from "./refs";

// Whether the pull request has moved past the commit its review read, and what the overview's
// moved callout says and offers about it (`components/PullRequestMovedLine.tsx`). A review is a
// snapshot of one head commit (`reviewOrigin.reviewedHead`); GitHub's facts say where the head is
// now. Decided here so every state has a test:
//
//   - **Nothing** while either is unknown — no reviewed commit recorded, GitHub's facts not
//     loaded, or the compare that words the line still on its way — and when the two are the
//     same commit. A line that appeared and then changed its words a second later would be read
//     twice; one that appears once with its count is read once.
//   - **The sentence**, from GitHub's compare of the two (`GitHubComparison`), and it claims
//     only what the compare says. Commits on top of the reviewed one (`ahead`) are counted, with
//     no name: the compare does not say who pushed them, and the pull request's author is often
//     not who did (a maintainer's fix-up, a bot's update). Histories that split (`diverged`) are
//     a force-push. A head that is an ancestor of the reviewed commit (`behind`) is not: either
//     the pull request was reset to an older commit, or the review read commits that were never
//     pushed (an author's own agent, run before the push), and the compare cannot tell which —
//     so the line says only that GitHub's head is older. When the compare could not be read —
//     the reviewed commit gone from GitHub after a force-push, or never pushed — the line names
//     GitHub's head and claims nothing about how it got there.
//   - **Fetch new commits**, only when the session reads the worktree Review Pull Request… made
//     for this pull request, that worktree does not yet stand on GitHub's head, the pull request
//     is open, and GitHub's head is not older than the reviewed commit — there is nothing new to
//     fetch then, and the fetch would move the worktree back. The fetch is that flow's own, under all its rules: it moves the worktree
//     only when it holds no work (`main/pull-request/flow.ts`).
//   - **No fetch to offer** for commits pushed on top (the session reads something other than
//     the worktree, or the pull request is closed): the sentence adds "It does not cover them.",
//     the consequence a button would otherwise have implied.
//   - **After the fetch** — the worktree stands on GitHub's head, re-derived from the worktree
//     list, not remembered from a click — the line says plainly that the review is still of the
//     commit the agent read, and offers the re-review prompt (`pullRequestReReviewPrompt`) — after
//     a force-push too. The reviewed commit is then no ancestor of the head, so nothing on the
//     line says the new commits came after it, but a review of a rewritten history still wants
//     one of the new one.
//   - **A closed or merged pull request** keeps the sentence and offers nothing: there is no
//     review left to ask for.

/** What the moved callout draws. */
export type PullRequestMoved = {
  /** How the head moved, in one sentence. */
  sentence: string;
  /** The worktree this session reads now stands on GitHub's head. The review does not. */
  fetched: boolean;
  /** Fetch new commits is offered, with the branch GitHub says the pull request targets as the
   * flow's base — or null when it is not. */
  fetch: { base: PullRequestBase } | null;
  /** Copy re-review prompt is offered. */
  reReview: boolean;
  /** GitHub's head now. */
  head: CommitSha;
};

export type PullRequestMovedInput = {
  /** The commit the review read, or null for an artifact that predates the field. */
  reviewedHead: CommitSha | null;
  /** GitHub's facts about the pull request, or null before anything was asked. */
  info: Loadable<GitHubPullRequestInfo> | null;
  /** GitHub's compare of `reviewedHead` with the head in `info`, or null before it was asked. */
  compare: Loadable<GitHubComparison> | null;
  /** The worktree Review Pull Request… made that this session reads, or null for a session that
   * reads anything else (`sessionWorktree`). */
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
  // A closed or merged pull request has no review left to ask for, and an older head has nothing
  // new to fetch.
  const offers = facts.state === "open" && !words.older;
  const fetched = worktree !== null && worktree.head === facts.head;
  const base = facts.base === null ? null : PullRequestBase.safeParse(facts.base);
  const fetch =
    offers && worktree !== null && !fetched && base?.success === true ? { base: base.data } : null;
  return {
    // With no fetch to offer, the count alone leaves the reader to work out what it means for
    // the review on screen, so the sentence says it.
    sentence:
      words.pushed !== null && fetch === null && !fetched
        ? `${words.sentence} It does not cover ${words.pushed === 1 ? "it" : "them"}.`
        : words.sentence,
    fetched,
    fetch,
    reReview: offers && fetched,
    head: facts.head,
  };
}

/** The line's sentence; whether GitHub's head is older than the reviewed commit, when the line
 * offers nothing; and how many commits were pushed on top of it, which the review does not cover
 * (null when none were: a force-push, an older head, an unreadable compare). */
type MovedWords = { sentence: string; older: boolean; pushed: number | null };

/** The words, or null while the compare that words them is still to come. */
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
      // Two shas GitHub calls the same commit: nothing moved that a reader could act on.
      return null;
  }
}

/** How far the moved callout is from being decided, for what the page holds in its place:
 * `unknown` while GitHub's facts are on their way — the line may or may not come, and the facts
 * line under the name arrives in the same moment; `awaited` once they say the head is not the
 * reviewed commit and the compare that words the line is on its way — the line is coming, so its
 * row is held; `settled` when there is nothing left to wait for (no reviewed commit recorded, the
 * facts failed, the head is the reviewed commit, or the compare answered). The overview's branch
 * line waits for `settled` too, so it never shows and then gives way to the callout. */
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

/** Why Fetch new commits is offered but cannot run now, as its tooltip says it, or null when it
 * can: one fetch runs at a time, for any pull request, and none while Review Pull Request… runs
 * an operation of its own. `about` is this line's pull request (`refetchKey`); its own fetch
 * running is the button's spinner, not a reason. */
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

/** The worktree Review Pull Request… made for `pr` that the session reads — the same directory,
 * of the same pull request (GitHub's names are case-insensitive, and the list reads them back
 * lowercased) — or null. The list is the flow's own (`pr:worktrees`); null until it is loaded. */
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

/** The re-review prompt: the reader's template with `{since}` the commit the review read and
 * `{head}` the one the worktree stands on now. `{base}` is the branch GitHub says the pull
 * request targets — the worktree list does not keep the remote-tracking name the first prompt
 * had, and the default template does not use it. */
export function reReviewPrompt(
  template: string,
  pr: PullRequest,
  worktree: PullRequestWorktree,
  base: string,
  since: CommitSha,
  head: CommitSha,
): string {
  return expandPrompt(template, {
    pr: pullRequestUrl(pr),
    worktree: worktree.path,
    base,
    head,
    since,
  });
}
