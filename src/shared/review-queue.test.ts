import { describe, expect, it } from "vitest";
import { githubPullRequestOf } from "./pull-request";
import { A, B, BASE, HEAD, OTHER, item, review, rowOf } from "./queue-fixtures";
import type { RecentReview } from "./review-ipc";
import {
  AGENT_WORKING_MS,
  stageOf,
  standingOf,
  type QueuePress,
  type QueueRun,
} from "./review-queue";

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
});

describe("stageOf, one stage at a time", () => {
  const NOW = Date.parse("2026-12-08T12:00:00Z");
  const reviewAt = (
    overrides: Partial<NonNullable<RecentReview["summary"]>>,
    progress = null as RecentReview["progress"],
  ): RecentReview => {
    const base = review("/r/1", HEAD);
    return { ...base, summary: { ...base.summary!, ...overrides }, progress };
  };
  const stage = (
    queued = item(),
    recents: RecentReview[] = [],
    press: QueuePress | null = null,
    run: QueueRun | null = null,
  ) => {
    const row = rowOf(queued, recents);
    return row === null ? null : stageOf(row, press, run, NOW);
  };

  it("is requested when a review is asked and nothing here reads a commit", () => {
    expect(stage(item({ requested: true }))).toEqual({ kind: "requested", again: false });
  });

  it("is newCommits when the head moved past the reader's last review", () => {
    expect(stage(item(), [review("/r/1", A)])).toEqual({ kind: "newCommits", since: A });
  });

  it("is agentWorking after a press at the head, until an hour has passed", () => {
    const press: QueuePress = { head: HEAD, at: NOW - 4 * 60_000, action: { kind: "review" } };
    expect(stage(item({ requested: true }), [], press)).toEqual({
      kind: "agentWorking",
      pressedAt: press.at,
      action: { kind: "review" },
    });
    const stale = { ...press, at: NOW - AGENT_WORKING_MS };
    expect(stage(item({ requested: true }), [], stale)?.kind).toBe("requested");
    expect(stage(item({ requested: true }), [], { ...press, head: A })?.kind).toBe("requested");
  });

  it("is requested again once the run the press started ended without a review", () => {
    const press: QueuePress = { head: HEAD, at: NOW - 4 * 60_000, action: { kind: "review" } };
    const asked = item({ requested: true });
    expect(stage(asked, [], press, { startedAt: press.at, ended: false })?.kind).toBe(
      "agentWorking",
    );
    expect(stage(asked, [], press, { startedAt: press.at - 1, ended: true })?.kind).toBe(
      "agentWorking",
    );
    expect(stage(asked, [], press, { startedAt: press.at, ended: true })).toEqual({
      kind: "requested",
      again: false,
    });
  });

  it("is ready once the pressed review arrives on a pull request asked again at the head the reader reviewed", () => {
    const mine = { state: "commented", at: null, commit: HEAD } as const;
    const askedAgain = item({ requested: true, mine });
    const earlier = review("/r/1", HEAD);
    const press: QueuePress = { head: HEAD, at: NOW - 4 * 60_000, action: { kind: "review" } };
    expect(stage(askedAgain, [earlier])).toEqual({ kind: "requested", again: true });
    expect(stage(askedAgain, [earlier], press)?.kind).toBe("agentWorking");
    const arrived = { ...review("/r/2", HEAD), modified: new Date(NOW - 60_000).toISOString() };
    expect(stage(askedAgain, [arrived, earlier], press)).toEqual({
      kind: "ready",
      review: arrived,
    });
  });

  it("is ready when a review of the head arrived and nothing in it is read", () => {
    const arrived = reviewAt({ comments: 5, blocking: 1 });
    expect(stage(item({ requested: true }), [arrived])).toEqual({ kind: "ready", review: arrived });
  });

  it("is reading once the reader read into the review of the head", () => {
    const opened = reviewAt({}, { read: 3, total: 6 });
    expect(stage(item(), [opened])).toEqual({ kind: "reading", review: opened, read: 3, total: 6 });
  });

  it("is draftsPending while the review of the head has drafts pending on GitHub", () => {
    const posted = reviewAt({ pending: 4 }, { read: 6, total: 6 });
    expect(stage(item(), [posted])).toEqual({ kind: "draftsPending", review: posted, drafts: 4 });
  });

  it("is waiting once the reader's GitHub review is at the head", () => {
    const mine = { state: "changesRequested", at: null, commit: HEAD } as const;
    expect(stage(item({ mine }))).toEqual({ kind: "waiting", mine: "changesRequested" });
  });
});
