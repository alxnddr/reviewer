import type { GitHubQueueItem } from "./github-ipc";
import { githubPullRequestOf, type PullRequest } from "./pull-request";
import type { RecentReview } from "./review-ipc";
import { queueRows, type QueueRow } from "./review-queue";

// The review queue's test inputs: one GitHub queue item and one review made here, each built from
// a few overrides. Shared by the standing's tests (`review-queue.test.ts`), the window's words and
// actions (`renderer/src/lib/review-queue.test.ts`) and the background check's rule
// (`queue-watch.test.ts`), so the three read one picture of a pull request and its reviews.

export const PR = githubPullRequestOf({ owner: "acme", repo: "widget" }, 482);
export const OTHER = githubPullRequestOf({ owner: "acme", repo: "widget" }, 7);
export const A = "a".repeat(40);
export const B = "b".repeat(40);
export const HEAD = "d".repeat(40);
export const BASE = "e".repeat(40);

/** A queue item for `PR` at `HEAD`, nothing asked and nothing of the reader's, then `overrides`. */
export function item(overrides: Partial<GitHubQueueItem> = {}): GitHubQueueItem {
  return {
    pullRequest: PR,
    title: "Use websockets for the queue",
    author: "sam",
    draft: false,
    updatedAt: "2026-12-08T10:00:00Z",
    base: "main",
    head: HEAD,
    requested: false,
    mine: null,
    ...overrides,
  };
}

/** A review of `pr` that read `base..reviewedHead`, listed at `path`. */
export function review(
  path: string,
  reviewedHead: string | null,
  base: string = BASE,
  pr: PullRequest = PR,
): RecentReview {
  return {
    path,
    modified: "2026-12-07T10:00:00.000Z",
    summary: {
      repoPath: "/userData/worktrees/acme/widget-482",
      repoName: "widget-482",
      base,
      head: reviewedHead ?? "feature",
      title: `Review ${path}`,
      comments: 0,
      blocking: 0,
      layers: 0,
      portable: false,
      verdict: null,
      pr,
      pending: 0,
      reviewedHead,
    },
    progress: null,
  };
}

/** The one row `queueRows` makes of `queued` over `recents`, or null when it makes none. */
export function rowOf(queued: GitHubQueueItem, recents: RecentReview[] = []): QueueRow | null {
  return queueRows({ items: [queued], total: 1 }, recents)[0] ?? null;
}
