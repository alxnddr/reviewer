import { describe, expect, it } from "vitest";
import { A, B, BASE, HEAD, OTHER, PR, item, review, rowOf } from "../../../shared/queue-fixtures";
import { queueRows } from "../../../shared/review-queue";
import { reviewedHere } from "./recent-reviews";
import {
  claimedReviews,
  queueBands,
  queueActionFor,
  queuePrompt,
  standingPhrase,
} from "./review-queue";

describe("queueRows", () => {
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
