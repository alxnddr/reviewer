import { describe, expect, it } from "vitest";
import type { ReviewSubmission } from "../../../shared/github-posting";
import { afterSubmit, NO_POSTING, type PostingState } from "./github-posting";
import { submitButton, submitPanel, submittedSentence } from "./github-submit-panel";

const A = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };

describe("submitting the review from the sheet", () => {
  const sending: PostingState = {
    ...NO_POSTING,
    busy: true,
    submission: { phase: "sending", submitAs: "approve" },
  };
  const choice = { submitAs: "approve" as const, summary: "" };

  it("says what goes with the review, and refuses a comment with nothing in it", () => {
    const panel = (
      posting: number,
      pending: number,
      submitAs: ReviewSubmission = "approve",
      summary = "",
    ) => submitPanel({ choice: { submitAs, summary }, posting, pending, ownPullRequest: false });
    expect(panel(3, 2).whatGoes).toBe(
      "Posts 3 comments, then submits them with the 2 already pending on GitHub.",
    );
    expect(panel(1, 0).whatGoes).toBe("Posts 1 comment and submits it with your review.");
    expect(panel(0, 1).whatGoes).toBe("Submits the comment pending on GitHub.");
    expect(panel(0, 0, "approve").blocked).toBeNull();
    expect(panel(0, 0, "comment").blocked).toBe("nothingToSubmit");
    expect(panel(0, 0, "requestChanges", "Please split this.").blocked).toBeNull();
  });

  it("refuses approving or requesting changes on the reader's own pull request", () => {
    const own = (submitAs: "comment" | "approve" | "requestChanges") =>
      submitPanel({
        choice: { submitAs, summary: "" },
        posting: 1,
        pending: 0,
        ownPullRequest: true,
      }).blocked;
    expect([own("comment"), own("approve"), own("requestChanges")]).toEqual([
      null,
      "ownPullRequest",
      "ownPullRequest",
    ]);
  });

  it("marks the review submitted and counts the comments that went with it", () => {
    const next = afterSubmit(sending, [A.id], choice, {
      ok: true,
      value: {
        post: {
          outcomes: { [A.id]: { kind: "posted" } },
          state: {
            comments: { [A.id]: { state: "submitted", postable: null, url: null } },
            unverified: null,
          },
          stoppedBy: null,
        },
        notSubmitted: null,
      },
    });
    expect(next.busy).toBe(false);
    expect(next.submission).toEqual({ phase: "submitted", submitAs: "approve", comments: 1 });
    expect(submittedSentence("approve", 1)).toBe("You approved the pull request, with 1 comment.");
  });

  it("holds a moved head as the question, remembering it was a submit", () => {
    const next = afterSubmit(sending, [A.id], choice, {
      ok: false,
      failure: { code: "headMoved", head: "b".repeat(40) },
    });
    expect(next.headMoved).toEqual({ head: "b".repeat(40), ids: [A.id], submit: choice });
    expect(next.submission).toBeNull();
  });

  it("says a post that stopped partway kept the review from going", () => {
    const next = afterSubmit(sending, [A.id], choice, {
      ok: true,
      value: {
        post: {
          outcomes: { [A.id]: { kind: "failed", failure: { code: "network" } } },
          state: { comments: {}, unverified: null },
          stoppedBy: { code: "network" },
        },
        notSubmitted: { code: "network" },
      },
    });
    expect(next.stopped?.failure).toEqual({ code: "network" });
    expect(next.submission).toEqual({
      phase: "failed",
      submitAs: "approve",
      failure: { code: "notAllPosted" },
    });
  });
});

describe("the title bar's Submit review button", () => {
  it("counts the comments that would go: the ones it posts and the ones already pending", () => {
    expect(submitButton({ busy: false, canPostHere: true, posting: 2, pending: 1 })).toEqual({
      kind: "ready",
      going: 3,
    });
    expect(submitButton({ busy: false, canPostHere: true, posting: 0, pending: 0 })).toEqual({
      kind: "ready",
      going: 0,
    });
  });

  it("still shows when posting is blocked, with no count, so the sheet can say why", () => {
    expect(submitButton({ busy: false, canPostHere: false, posting: 2, pending: 0 })).toEqual({
      kind: "blocked",
    });
  });

  it("shows that a post or a submit is under way", () => {
    expect(submitButton({ busy: true, canPostHere: true, posting: 2, pending: 0 })).toEqual({
      kind: "posting",
    });
  });
});
