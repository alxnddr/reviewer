import { afterEach, describe, expect, it, vi } from "vitest";
import { SHA_OTHER } from "./fixtures";
import { fakeGitHub } from "../../../test-support/posting/github-fixture";
import {
  ALSO,
  ARTIFACT,
  type Harness,
  harness,
  OFF,
  ON,
  SESSION_ID,
} from "../../../test-support/posting/poster-fixture";

afterEach(() => {
  vi.restoreAllMocks();
});

function watchConsole(): void {
  for (const method of ["log", "error", "warn", "info", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
}

describe("submitting the review", () => {
  it("posts the ready comments into a new pending review, then submits it as asked", async () => {
    const h = harness();
    const answer = await h.submit([ON, ALSO], "approve", "Looks good.");
    expect(answer).toMatchObject({ ok: true, value: { notSubmitted: null } });
    expect(h.github.names()).toEqual([
      "PendingReview",
      "StartPendingReview",
      "AddPendingThread",
      "AddPendingThread",
      "PendingReview",
      "SubmitReview",
    ]);
    const submitted = h.github.operations.at(-1);
    expect(submitted?.variables).toEqual({
      reviewId: "PRR_review1",
      submitAs: "APPROVE",
      body: "Looks good.",
    });
    expect([...h.github.state.reviews.values()].map((review) => review.state)).toEqual([
      "APPROVED",
    ]);
    if (answer.ok) {
      expect(answer.value.post.state.comments[ON.id]?.state).toBe("submitted");
      expect(answer.value.post.state.comments[ALSO.id]?.state).toBe("submitted");
    }
    expect(
      Object.values(h.records.get(ARTIFACT)?.comments ?? {}).map((entry) => entry.state),
    ).toEqual(["submitted", "submitted"]);
  });

  it("submits the drafts already pending, with no summary left out of the request", async () => {
    const h = harness();
    await h.ask([ON]);
    const answer = await h.submit([], "comment");
    expect(answer).toMatchObject({ ok: true, value: { notSubmitted: null } });
    expect(h.github.names().slice(-2)).toEqual(["PendingReview", "SubmitReview"]);
    expect(h.github.operations.at(-1)?.variables).toEqual({
      reviewId: "PRR_review1",
      submitAs: "COMMENT",
    });
  });

  it("does not mark a draft the reader deleted on GitHub as submitted", async () => {
    const h = harness();
    await h.ask([ON, ALSO]);
    const review = h.github.state.reviews.get("PRR_review1");
    if (review !== undefined) {
      review.comments = review.comments.slice(1);
    }
    expect(await h.submit([], "comment")).toMatchObject({
      ok: true,
      value: { notSubmitted: null },
    });
    expect(Object.values(h.records.get(ARTIFACT)?.comments ?? {}).map((e) => e.state)).toEqual([
      "submitted",
    ]);
  });

  it("approves with nothing pending by starting the review it submits", async () => {
    const h = harness();
    const answer = await h.submit([], "approve");
    expect(answer).toMatchObject({ ok: true, value: { notSubmitted: null } });
    expect(h.github.names()).toEqual(["PendingReview", "StartPendingReview", "SubmitReview"]);
  });

  it("refuses an approval or a request for changes on the reader's own pull request, posting nothing", async () => {
    const h = harness({ github: fakeGitHub({ author: "SAM" }) });
    for (const submitAs of ["approve", "requestChanges"] as const) {
      expect(await h.submit([ON], submitAs, "Mine.")).toEqual({
        ok: false,
        failure: { code: "ownPullRequest" },
      });
    }
    expect(h.github.operations).toEqual([]);
    expect(await h.submit([ON], "comment")).toMatchObject({
      ok: true,
      value: { notSubmitted: null },
    });
  });

  it("refuses a comment with no summary and nothing in the review", async () => {
    const h = harness();
    const answer = await h.submit([], "comment", "   ");
    expect(answer).toMatchObject({
      ok: true,
      value: { notSubmitted: { code: "nothingToSubmit" } },
    });
    expect(h.github.names()).toEqual(["PendingReview"]);
  });

  it("asks before submitting over a moved head, and submits over the head the reader accepted", async () => {
    const h = harness({ github: fakeGitHub({ head: SHA_OTHER }) });
    expect(await h.submit([ON], "approve")).toEqual({
      ok: false,
      failure: { code: "headMoved", head: SHA_OTHER },
    });
    expect(h.github.operations).toEqual([]);
    expect(await h.submit([ON], "approve", "", SHA_OTHER)).toMatchObject({
      ok: true,
      value: { notSubmitted: null },
    });
  });

  it("does not submit when a comment of it was not posted, and says what posting came to", async () => {
    const h = harness();
    const answer = await h.submit([ON, OFF], "approve");
    expect(answer).toMatchObject({
      ok: true,
      value: {
        post: { outcomes: { [OFF.id]: { kind: "failed", failure: { code: "lineNotInDiff" } } } },
        notSubmitted: { code: "notAllPosted" },
      },
    });
    expect(h.github.names()).not.toContain("SubmitReview");
  });
});

describe("what posting never does", () => {
  async function everyFlow(): Promise<{ h: Harness; answers: unknown[] }> {
    watchConsole();
    const github = fakeGitHub({ threads: ["ok", "landedLost", "lost", "null"] });
    const h = harness({ github });
    const answers: unknown[] = [
      await h.ask([ON]),
      await h.ask([ALSO, OFF]),
      await h.ask([ALSO]),
      await h.ask([ALSO]),
      await h.poster.posted(SESSION_ID),
      await h.poster.remove({ sessionId: SESSION_ID, commentId: ON.id }),
    ];
    github.state.head = SHA_OTHER;
    answers.push(await h.ask([ON]));
    return { h, answers };
  }

  it("never asks GitHub to submit, approve or request changes", async () => {
    const { h } = await everyFlow();
    for (const operation of h.github.operations) {
      expect(operation.query).not.toMatch(/submit|event/iu);
      expect(Object.keys(operation.variables)).not.toContain("event");
      expect(JSON.stringify(operation.variables)).not.toMatch(
        /\b(?:APPROVE|REQUEST_CHANGES|COMMENT)\b/u,
      );
    }
    expect(new Set(h.github.names())).toEqual(
      new Set([
        "PendingReview",
        "StartPendingReview",
        "AddPendingThread",
        "PostedReviews",
        "CommentState",
        "DeletePendingComment",
      ]),
    );
  });

  it("sends no credential of its own: gh signs every request", async () => {
    const { h } = await everyFlow();
    for (const call of h.github.fake.calls) {
      expect(call.init.headers).not.toHaveProperty("Authorization");
    }
  });
});
