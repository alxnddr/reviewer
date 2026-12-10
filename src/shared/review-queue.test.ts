import { describe, expect, it } from "vitest";
import { githubPullRequestOf } from "./pull-request";
import { A, B, BASE, HEAD, OTHER, item, review, rowOf } from "./queue-fixtures";
import { standingOf } from "./review-queue";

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
