import { describe, expect, it } from "vitest";
import { A, B, BASE, HEAD, OTHER, PR, item, review, rowOf } from "../../../shared/queue-fixtures";
import { queueRows } from "../../../shared/review-queue";
import { reviewedHere } from "./recent-reviews";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { withPressNotes } from "../../../shared/pull-request-prompt";
import {
  queueBands,
  queueActionFor,
  queueEntryBands,
  queuePrompt,
  stackPress,
  stageLine,
} from "./review-queue";

describe("queueRows", () => {
  it("agrees with reviewedHere on which review is the newest", () => {
    const recents = [review("/r/2", B), review("/r/1", A)];
    expect(rowOf(item(), recents)?.reviews[0]?.review).toBe(reviewedHere(recents, PR));
  });
});

describe("queueBands", () => {
  it("bands rows by stage, keeps GitHub's order inside a band, and drops empty bands", () => {
    const asked = item({ pullRequest: OTHER, requested: true });
    const moved = item();
    const rows = queueRows({ items: [asked, moved], total: 2 }, [review("/r/1", A)]);
    expect(queueBands(rows).map((band) => [band.kind, band.rows.map((row) => row.item)])).toEqual([
      ["toReview", [asked, moved]],
    ]);
  });
});

// A stack of three in acme/widget (#11 at the trunk, #12, #13 on top), the reader asked on all of
// them, an unrelated pull request between them in GitHub's order, and #11 already reviewed here.
describe("stacks in the queue", () => {
  const layer = (number: number, position: number, head = HEAD) =>
    item({
      pullRequest: githubPullRequestOf({ owner: "acme", repo: "widget" }, number),
      requested: true,
      head,
      stack: { number: 4, size: 3, trunk: "main", position },
    });
  const top = layer(13, 3);
  const middle = layer(12, 2);
  const bottom = layer(11, 1, A);
  const other = item({ pullRequest: OTHER, requested: true });
  const recents = [review("/r/11", A, BASE, bottom.pullRequest)];
  const rows = queueRows({ items: [top, other, middle, bottom], total: 4 }, recents);

  it("draws a stack once, bottom layer first, in the first band any layer is in", () => {
    const drawn = queueEntryBands(rows).map((band) => [
      band.kind,
      band.entries.map((entry) =>
        entry.kind === "row"
          ? entry.row.item.pullRequest.number
          : entry.stack.rows.map((row) => row.item.pullRequest.number),
      ),
    ]);
    expect(drawn).toEqual([
      ["toRead", [[11, 12, 13]]],
      ["toReview", [7]],
    ]);
  });

  it("offers each layer still to review, or the whole stack from its trunk to its top", () => {
    const group = queueEntryBands(rows)
      .flatMap((band) => band.entries)
      .find((entry) => entry.kind === "stack");
    if (group?.kind !== "stack") {
      throw new Error("no stack drawn");
    }
    const press = stackPress(group.stack);
    expect(press?.each.map(({ row }) => row.item.pullRequest.number)).toEqual([12, 13]);
    expect(press?.whole?.top.item.pullRequest.number).toBe(13);
    expect(press?.whole?.trunk).toBe("main");
  });

  it("is a plain row when only one layer is in the queue", () => {
    const alone = queueRows({ items: [top, other], total: 2 }, []);
    expect(queueEntryBands(alone)[0]?.entries.map((entry) => entry.kind)).toEqual(["row", "row"]);
  });
});

describe("withPressNotes", () => {
  it("adds the reader's focus and a whole stack's scope after the template's prompt", () => {
    expect(withPressNotes("Review it.\n", { focus: "  ", stack: null })).toBe("Review it.");
    expect(
      withPressNotes("Review it.", {
        focus: "the retry path",
        stack: { position: 3, size: 3, trunk: "origin/main" },
      }),
    ).toBe(
      "Review it.\n\nThis pull request is layer 3 of a stack of 3. Review the stack as one change: every commit from origin/main up to this pull request's head, not only its own layer.\n\nThe reader asks you to focus this review on:\n\nthe retry path",
    );
  });
});

describe("stageLine", () => {
  it("says a ready review's findings and how many block", () => {
    const arrived = review("/r/1", HEAD);
    const counted = { ...arrived, summary: { ...arrived.summary!, comments: 5, blocking: 1 } };
    expect(stageLine({ kind: "ready", review: counted }, 0)).toEqual({
      text: "Review ready",
      detail: "5 findings, 1 blocking",
      mark: null,
    });
  });
});

describe("queuePrompt", () => {
  const prepared = {
    worktree: "/wt/acme/widget-482",
    head: HEAD,
    base: "origin/main",
    change: "moved",
  } as const;
  const history = "/userData/history/acme/widget-482.md";

  it("builds the one template's prompt with the remote-tracking base the fetch updated", () => {
    expect(queuePrompt(PR, prepared, history, "R {pr} {base} {head} {worktree} {history}")).toBe(
      `R https://github.com/acme/widget/pull/482 origin/main ${HEAD} /wt/acme/widget-482 ${history}`,
    );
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
