import { describe, expect, it } from "vitest";
import type { GitHubQueueItem } from "../../../shared/github-ipc";
import { githubPullRequestOf, type PullRequest } from "../../../shared/pull-request";
import type { RecentReview } from "../../../shared/review-ipc";
import { reviewedHere } from "./recent-reviews";
import {
  claimedReviews,
  queueBands,
  queueActionFor,
  queuePrompt,
  queueRows,
  standingOf,
  standingPhrase,
  type QueueRow,
} from "./review-queue";

const PR = githubPullRequestOf({ owner: "acme", repo: "widget" }, 482);
const OTHER = githubPullRequestOf({ owner: "acme", repo: "widget" }, 7);
const A = "a".repeat(40);
const B = "b".repeat(40);
const HEAD = "d".repeat(40);
const BASE = "e".repeat(40);

function item(overrides: Partial<GitHubQueueItem> = {}): GitHubQueueItem {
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
function review(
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
function rowOf(queued: GitHubQueueItem, recents: RecentReview[] = []): QueueRow | null {
  return queueRows({ items: [queued], total: 1 }, recents)[0] ?? null;
}

describe("standingOf, one arm at a time", () => {
  it("is a first review when a request is open and nothing of the reader's says a commit", () => {
    expect(rowOf(item({ requested: true }))?.standing).toEqual({ kind: "review", again: false });
  });

  it("is a review asked again when the reader's submitted review is at the head and a request is open", () => {
    const mine = { state: "commented", at: "2026-12-07T10:00:00Z", commit: HEAD } as const;
    expect(rowOf(item({ requested: true, mine }))?.standing).toEqual({
      kind: "review",
      again: true,
    });
  });

  it("is waiting when the reader's submitted review is at the head and nothing is asked", () => {
    const mine = { state: "approved", at: "2026-12-07T10:00:00Z", commit: HEAD } as const;
    expect(rowOf(item({ mine }))?.standing).toEqual({ kind: "waiting" });
  });

  it("is in progress when a review here reads the head", () => {
    expect(rowOf(item({ requested: true }), [review("/r/1", HEAD)])?.standing).toEqual({
      kind: "inProgress",
    });
  });

  it("is a re-review since the commit the newest review here read", () => {
    expect(rowOf(item(), [review("/r/2", B), review("/r/1", A)])?.standing).toEqual({
      kind: "reReview",
      since: B,
    });
  });

  it("is a re-review since the reader's submitted review when no review here says a commit", () => {
    const mine = { state: "changesRequested", at: "2026-12-07T10:00:00Z", commit: A } as const;
    expect(rowOf(item({ mine }))?.standing).toEqual({ kind: "reReview", since: A });
  });

  it("is waiting when something of the reader's exists with no commit known and nothing is asked", () => {
    const mine = { state: "commented", at: null, commit: null } as const;
    expect(rowOf(item({ mine }))?.standing).toEqual({ kind: "waiting" });
    expect(rowOf(item(), [review("/r/1", null)])?.standing).toEqual({ kind: "waiting" });
  });

  it("is not in the queue when nothing is asked of the reader and nothing of theirs exists", () => {
    expect(rowOf(item())).toBeNull();
    expect(standingOf(item(), [])).toBeNull();
  });
});

describe("standingOf, in order", () => {
  it("lets each rule win over the ones after it", () => {
    const submittedAtHead = { state: "approved", at: null, commit: HEAD } as const;
    const submittedEarlier = { state: "approved", at: null, commit: A } as const;
    // 1 over 2: a review here at the head, and the reader already submitted at it.
    expect(rowOf(item({ mine: submittedAtHead }), [review("/r/1", HEAD)])?.standing.kind).toBe(
      "waiting",
    );
    // 2 over 3: an earlier review read A, a newer one here reads the head.
    expect(
      rowOf(item({ mine: submittedEarlier }), [review("/r/2", HEAD), review("/r/1", A)])?.standing
        .kind,
    ).toBe("inProgress");
    // 3 over 4: asked, and a review here read an older commit.
    expect(rowOf(item({ requested: true }), [review("/r/1", A)])?.standing).toEqual({
      kind: "reReview",
      since: A,
    });
    // 4 over 5: asked, and the only review here says no commit.
    expect(rowOf(item({ requested: true }), [review("/r/1", null)])?.standing).toEqual({
      kind: "review",
      again: false,
    });
  });

  it("takes a review here over the reader's submitted one for the commit a re-review starts at", () => {
    const mine = { state: "commented", at: null, commit: A } as const;
    expect(rowOf(item({ mine }), [review("/r/1", B)])?.standing).toEqual({
      kind: "reReview",
      since: B,
    });
  });
});

describe("queueRows", () => {
  it("says which of three revisions start at the one before", () => {
    const first = review("/r/1", A, BASE);
    const second = review("/r/2", B, A);
    const third = review("/r/3", HEAD, B);
    const row = rowOf(item(), [third, second, first]);
    expect(row?.reviews).toEqual([
      { review: third, covers: "sinceEarlier", atHead: true },
      { review: second, covers: "sinceEarlier", atHead: false },
      { review: first, covers: "whole", atHead: false },
    ]);
  });

  it("joins an artifact written before reviewedHead as a whole review that reads no commit", () => {
    const old = review("/r/old", null);
    const row = rowOf(item({ requested: true }), [old]);
    expect(row?.reviews).toEqual([{ review: old, covers: "whole", atHead: false }]);
  });

  it("matches a pull request whatever the case of its owner and repository", () => {
    const shouted = review(
      "/r/1",
      A,
      BASE,
      githubPullRequestOf({ owner: "ACME", repo: "Widget" }, 482),
    );
    expect(rowOf(item({ requested: true }), [shouted])?.reviews.map((r) => r.review)).toEqual([
      shouted,
    ]);
  });

  it("leaves out the reviews of another pull request", () => {
    const elsewhere = review("/r/9", A, BASE, OTHER);
    expect(rowOf(item({ requested: true }), [elsewhere])?.reviews).toEqual([]);
  });

  it("agrees with reviewedHere on which review is the newest", () => {
    const recents = [review("/r/2", B), review("/r/1", A)];
    expect(rowOf(item(), recents)?.reviews[0]?.review).toBe(reviewedHere(recents, PR));
  });
});

describe("queueBands and claimedReviews", () => {
  it("bands rows in order, keeps GitHub's order inside a band, and drops empty bands", () => {
    const asked = item({ pullRequest: OTHER, requested: true });
    const moved = item();
    const rows = queueRows({ items: [asked, moved], total: 2 }, [review("/r/1", A)]);
    expect(queueBands(rows).map((band) => [band.kind, band.rows.map((row) => row.item)])).toEqual([
      ["needsReview", [asked, moved]],
    ]);
  });

  it("claims every review drawn under a pull request, and none of a pull request not in the queue", () => {
    const rows = queueRows({ items: [item({ requested: true })], total: 1 }, [
      review("/r/2", B),
      review("/r/1", A),
      review("/r/9", A, BASE, OTHER),
    ]);
    expect([...claimedReviews(rows)]).toEqual(["/r/2", "/r/1"]);
  });
});

describe("standingPhrase", () => {
  it("says why a row is in the first band, and nothing in the others", () => {
    expect(standingPhrase({ kind: "review", again: false })).toBe("Review requested");
    expect(standingPhrase({ kind: "review", again: true })).toBe("Requested again");
    expect(standingPhrase({ kind: "reReview", since: A })).toBe("New commits since your review");
    expect(standingPhrase({ kind: "inProgress" })).toBeNull();
    expect(standingPhrase({ kind: "waiting" })).toBeNull();
  });
});

describe("queuePrompt", () => {
  const prepared = {
    worktree: "/wt/acme/widget-482",
    head: HEAD,
    base: "origin/main",
    change: "moved",
  } as const;
  const templates = {
    review: "R {pr} {base} {head} {history}",
    reReview: "RR {base} {since} {head} {worktree} {history}",
  };
  const history = "/userData/history/acme/widget-482.md";

  it("builds a first review's prompt with the remote-tracking base the fetch updated", () => {
    expect(queuePrompt({ kind: "review" }, PR, "main", prepared, history, templates)).toBe(
      `R https://github.com/acme/widget/pull/482 origin/main ${HEAD} ${history}`,
    );
  });

  it("builds a re-review's prompt since the standing's commit, with GitHub's base branch", () => {
    expect(
      queuePrompt({ kind: "reReview", since: A }, PR, "main", prepared, history, templates),
    ).toBe(`RR main ${A} ${HEAD} /wt/acme/widget-482 ${history}`);
  });
});

// Review Pull Request…'s prompt after its fetch, from the same rule as the row's button: a dialog
// opened on a pull request the queue says has new commits since a review here builds the
// re-review, since the same commit, whether a row or the menu opened it.
describe("queueActionFor", () => {
  const recents = [review("/r/one.reviewer.json", A)];

  it("is the row's re-review since the commit an earlier review read", () => {
    const queue = { items: [item({ requested: true })], total: 1 };
    expect(queueActionFor(queue, recents, PR)).toEqual({ kind: "reReview", since: A });
    expect(queueActionFor(queue, recents, { ...PR, owner: "ACME" })).toEqual({
      kind: "reReview",
      since: A,
    });
  });

  it("is a first review with no queue loaded, a pull request the queue does not list, or a row with no action", () => {
    expect(queueActionFor(null, recents, PR)).toEqual({ kind: "review" });
    expect(queueActionFor({ items: [item()], total: 1 }, recents, OTHER)).toEqual({
      kind: "review",
    });
    // A review here reads GitHub's head: in progress, which offers nothing to start.
    const atHead = { items: [item()], total: 1 };
    expect(queueActionFor(atHead, [review("/r/two.reviewer.json", HEAD)], PR)).toEqual({
      kind: "review",
    });
  });
});
