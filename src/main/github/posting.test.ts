import { afterEach, describe, expect, it, vi } from "vitest";
import { commentFingerprint } from "../../shared/fingerprint";
import { postableDigest } from "../../shared/github-posting";
import { postableComment } from "../../shared/postable-comment";
import { jsonResponse, SHA_HEAD, SHA_OTHER } from "./fixtures";
import { PACE_MS } from "./posting-post";
import { commentUrlOf, fakeGitHub } from "../../../test-support/posting/github-fixture";
import {
  ALSO,
  ARTIFACT,
  comment,
  harness,
  NONE,
  OFF,
  ON,
  SESSION_ID,
} from "../../../test-support/posting/poster-fixture";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("posting pending comments", () => {
  it("starts a pending review at the reviewed commit and adds each comment as a line thread", async () => {
    const h = harness();
    const answer = await h.ask([ON, ALSO]);
    expect(answer).toMatchObject({
      ok: true,
      value: {
        outcomes: { [ON.id]: { kind: "posted" }, [ALSO.id]: { kind: "posted" } },
        state: {
          comments: { [ON.id]: { state: "pending" }, [ALSO.id]: { state: "pending" } },
          unverified: null,
        },
      },
    });
    expect(h.github.names()).toEqual([
      "PendingReview",
      "StartPendingReview",
      "AddPendingThread",
      "AddPendingThread",
    ]);
    const [start, range, single] = h.github.operations.slice(1);
    expect(start?.variables).toEqual({ pullRequestId: "PR_node1", commitOID: SHA_HEAD });
    expect(range?.variables).toEqual({
      reviewId: "PRR_review1",
      path: "README",
      line: 4,
      side: "RIGHT",
      startLine: 2,
      startSide: "RIGHT",
      body: postableComment(ON, {
        includeEvidence: false,
        references: {
          kind: "github",
          owner: "octocat",
          repo: "Hello-World",
          sha: SHA_HEAD,
          absentAtHead: new Set(),
        },
      }),
    });
    expect(single?.variables).not.toHaveProperty("startLine");
    expect(single?.variables).not.toHaveProperty("startSide");
    expect(h.records.get(ARTIFACT)?.comments[commentFingerprint(ON)]).toMatchObject({
      reviewId: "PRR_review1",
      state: "pending",
    });
  });

  it("posts the text main holds, with evidence only when the reader asked for it", async () => {
    const withEvidence = comment("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", { evidence: "ran it" });
    const off = harness({ comments: [withEvidence] });
    await off.ask([withEvidence]);
    expect(off.github.operations.at(-1)?.variables["body"]).not.toContain("<details>");
    const on = harness({ comments: [withEvidence], evidence: true });
    await on.ask([withEvidence]);
    expect(on.github.operations.at(-1)?.variables["body"]).toContain("<summary>Evidence</summary>");
  });

  it("refuses text the reader was not shown, before asking GitHub anything", async () => {
    const h = harness();
    const answer = await h.poster.post({
      sessionId: SESSION_ID,
      comments: [{ id: ON.id, postable: postableDigest("an older wording") }],
    });
    expect(answer).toEqual({ ok: false, failure: { code: "changedSinceShown" } });
    expect(h.github.fake.calls).toEqual([]);
  });

  it("refuses a comment with no text for the author", async () => {
    const h = harness();
    expect(await h.ask([NONE])).toEqual({ ok: false, failure: { code: "notPostable" } });
    expect(h.github.fake.calls).toEqual([]);
  });

  it("answers noToken while gh is not signed in, and asks nothing", async () => {
    const h = harness({ signedIn: false });
    expect(await h.ask([ON])).toEqual({ ok: false, failure: { code: "noToken" } });
    expect(h.github.fake.calls).toEqual([]);
  });

  it("stops at a moved head, and posts over exactly the head the reader accepted", async () => {
    const h = harness({ github: fakeGitHub({ head: SHA_OTHER }) });
    expect(await h.ask([ON])).toEqual({
      ok: false,
      failure: { code: "headMoved", head: SHA_OTHER },
    });
    expect(h.github.names()).toEqual([]);
    expect(await h.ask([ON], "2".repeat(40))).toMatchObject({
      ok: false,
      failure: { code: "headMoved" },
    });
    const posted = await h.ask([ON], SHA_OTHER);
    expect(posted).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "posted" } } },
    });
    expect(h.github.operations.find((op) => op.name === "StartPendingReview")?.variables).toEqual({
      pullRequestId: "PR_node1",
      commitOID: SHA_HEAD,
    });
  });

  it("refuses lines GitHub's diff leaves out without a write, and posts the rest", async () => {
    const h = harness();
    const answer = await h.ask([ON, OFF]);
    expect(answer).toMatchObject({
      ok: true,
      value: {
        outcomes: {
          [ON.id]: { kind: "posted" },
          [OFF.id]: { kind: "failed", failure: { code: "lineNotInDiff" } },
        },
      },
    });
    expect(h.github.names().filter((name) => name === "AddPendingThread")).toHaveLength(1);
  });

  it("maps GitHub's thread: null to lineNotInDiff", async () => {
    const h = harness({ github: fakeGitHub({ threads: ["null"] }) });
    expect(await h.ask([ON])).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "failed", failure: { code: "lineNotInDiff" } } } },
    });
    expect(h.records.get(ARTIFACT)?.comments ?? {}).toEqual({});
  });

  it("adds to the reader's own pending review at the reviewed commit, ignoring anyone else's", async () => {
    const github = fakeGitHub();
    github.state.reviews.set("PRR_someoneElse", {
      commit: SHA_OTHER,
      viewer: false,
      state: "PENDING",
      comments: [],
    });
    github.state.reviews.set("PRR_mine", {
      commit: SHA_HEAD,
      viewer: true,
      state: "PENDING",
      comments: [],
    });
    const h = harness({ github });
    await h.ask([ON]);
    expect(h.github.names()).toEqual(["PendingReview", "AddPendingThread"]);
    expect(h.github.operations.at(-1)?.variables["reviewId"]).toBe("PRR_mine");
  });

  it("refuses a pending review begun at another commit: its lines are another diff's", async () => {
    const github = fakeGitHub();
    github.state.reviews.set("PRR_mine", {
      commit: SHA_OTHER,
      viewer: true,
      state: "PENDING",
      comments: [],
    });
    const h = harness({ github });
    expect(await h.ask([ON])).toEqual({ ok: false, failure: { code: "pendingReviewConflict" } });
    expect(h.github.names()).toEqual(["PendingReview"]);
  });

  it("never posts a comment twice: a second click finds it recorded and still pending", async () => {
    const h = harness();
    await h.ask([ON]);
    const again = await h.ask([ON]);
    expect(again).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "alreadyPending" } } },
    });
    expect(h.github.names().filter((name) => name === "AddPendingThread")).toHaveLength(1);
    expect(h.github.state.reviews.get("PRR_review1")?.comments).toHaveLength(1);
  });

  it("serialises two clicks at once, so the second sees the first's thread", async () => {
    const h = harness();
    const [first, second] = await Promise.all([h.ask([ON]), h.ask([ON])]);
    expect(first).toMatchObject({ ok: true, value: { outcomes: { [ON.id]: { kind: "posted" } } } });
    expect(second).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "alreadyPending" } } },
    });
    expect(h.github.state.reviews.get("PRR_review1")?.comments).toHaveLength(1);
  });

  it("finds a thread whose answer was lost by its path, lines and text, and stops the batch", async () => {
    const h = harness({ github: fakeGitHub({ threads: ["landedLost"] }) });
    const answer = await h.ask([ON, ALSO]);
    expect(answer).toMatchObject({
      ok: true,
      value: {
        outcomes: { [ON.id]: { kind: "posted" }, [ALSO.id]: { kind: "skipped" } },
        state: { comments: { [ON.id]: { state: "pending" } } },
      },
    });
    expect(h.records.get(ARTIFACT)?.comments[commentFingerprint(ON)]).toMatchObject({
      threadId: null,
      commentId: "PRRC_comment2",
    });
    await h.ask([ON, ALSO]);
    expect(h.github.state.reviews.get("PRR_review1")?.comments).toHaveLength(2);
  });

  it("reports a lost write that did not land as the failure, and posts it later exactly once", async () => {
    const h = harness({ github: fakeGitHub({ threads: ["lost"] }) });
    expect(await h.ask([ON, ALSO])).toMatchObject({
      ok: true,
      value: {
        outcomes: {
          [ON.id]: { kind: "failed", failure: { code: "network" } },
          [ALSO.id]: { kind: "skipped" },
        },
      },
    });
    await h.ask([ON]);
    expect(h.github.state.reviews.get("PRR_review1")?.comments).toHaveLength(1);
  });

  it("finds a comment the record lost by its text, rather than posting it again", async () => {
    const h = harness();
    await h.ask([ON]);
    h.records.clear();
    expect(await h.ask([ON])).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "alreadyPending" } } },
    });
    expect(h.github.state.reviews.get("PRR_review1")?.comments).toHaveLength(1);
    expect(h.records.get(ARTIFACT)?.comments[commentFingerprint(ON)]?.commentId).toBe(
      "PRRC_comment2",
    );
  });

  it("calls a 401 unauthorized", async () => {
    const github = fakeGitHub();
    const refuse = (): Response => jsonResponse('{"message":"Bad credentials"}', { status: 401 });
    vi.mocked(github.fake.transport).mockImplementation((url: string, init: RequestInit) => {
      github.fake.calls.push({ url, init });
      return Promise.resolve(refuse());
    });
    expect(await harness({ github }).ask([ON])).toEqual({
      ok: false,
      failure: { code: "unauthorized" },
    });
  });

  it("refuses a comment already submitted on GitHub", async () => {
    const h = harness();
    await h.ask([ON]);
    const review = h.github.state.reviews.get("PRR_review1");
    if (review !== undefined) {
      review.state = "COMMENTED";
    }
    await h.poster.posted(SESSION_ID);
    expect(await h.ask([ON])).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "failed", failure: { code: "alreadySubmitted" } } } },
    });
  });
});

describe("posting edge cases", () => {
  const RENAME_AND_DELETE = `diff --git a/old/name.ts b/new/name.ts
similarity index 80%
rename from old/name.ts
rename to new/name.ts
index 1111111..2222222 100644
--- a/old/name.ts
+++ b/new/name.ts
@@ -1,4 +1,4 @@
 one
-two
+TWO
 three
 four
diff --git a/gone.ts b/gone.ts
deleted file mode 100644
index 3333333..0000000
--- a/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-a
-b
`;
  const THIRD = comment("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", { startLine: 6, endLine: 6 });

  it("posts a deletion on the old side, under a renamed file's new path, and a deleted file's range", async () => {
    const onOld = comment("11111111-1111-4111-8111-111111111111", {
      file: "old/name.ts",
      side: "deletions",
      startLine: 2,
      endLine: 2,
      postable: "See [the deleted file](gone.ts:1).",
    });
    const onGone = comment("33333333-3333-4333-8333-333333333333", {
      file: "gone.ts",
      side: "deletions",
      startLine: 1,
      endLine: 2,
    });
    const h = harness({
      comments: [onOld, onGone],
      github: fakeGitHub({ diff: RENAME_AND_DELETE }),
    });
    expect(await h.ask([onOld, onGone])).toMatchObject({
      ok: true,
      value: { outcomes: { [onOld.id]: { kind: "posted" }, [onGone.id]: { kind: "posted" } } },
    });
    const threads = h.github.operations.filter((op) => op.name === "AddPendingThread");
    expect(threads[0]?.variables).toMatchObject({ path: "new/name.ts", line: 2, side: "LEFT" });
    expect(threads[0]?.variables).not.toHaveProperty("startLine");
    expect(threads[0]?.variables["body"]).toBe("See the deleted file (`gone.ts:1`).");
    expect(threads[1]?.variables).toMatchObject({
      path: "gone.ts",
      line: 2,
      side: "LEFT",
      startLine: 1,
      startSide: "LEFT",
    });
  });

  it("never drafts again a comment that went out with a review since submitted", async () => {
    const h = harness();
    await h.ask([ON]);
    const old = h.github.state.reviews.get("PRR_review1");
    if (old !== undefined) {
      old.state = "COMMENTED";
    }
    expect(await h.ask([ON])).toMatchObject({
      ok: true,
      value: {
        outcomes: { [ON.id]: { kind: "failed", failure: { code: "alreadySubmitted" } } },
        state: { comments: { [ON.id]: { state: "submitted" } } },
      },
    });
    expect(h.github.names().filter((name) => name === "StartPendingReview")).toHaveLength(1);
    expect(h.github.names().filter((name) => name === "AddPendingThread")).toHaveLength(1);
  });

  it("posts again a comment whose review GitHub says is gone", async () => {
    const h = harness();
    await h.ask([ON]);
    h.github.state.reviews.delete("PRR_review1");
    expect(await h.ask([ON])).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "posted" } } },
    });
    expect(h.records.get(ARTIFACT)?.comments[commentFingerprint(ON)]?.reviewId).toBe("PRR_review3");
  });

  it("posts nothing for a recorded comment GitHub will not say anything about", async () => {
    const h = harness();
    await h.ask([ON]);
    h.github.state.reviews.delete("PRR_review1");
    h.github.state.forbidNodes = true;
    expect(await h.ask([ON])).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "failed", failure: { code: "forbidden" } } } },
    });
    expect(h.github.names().filter((name) => name === "AddPendingThread")).toHaveLength(1);
    expect(h.records.get(ARTIFACT)?.comments[commentFingerprint(ON)]?.state).toBe("pending");
  });

  it("keeps the record, unverified, when GitHub answers FORBIDDEN beside a null", async () => {
    const h = harness();
    await h.ask([ON]);
    h.github.state.forbidNodes = true;
    const before = structuredClone(h.records.get(ARTIFACT));
    expect(await h.poster.posted(SESSION_ID)).toMatchObject({
      ok: true,
      value: { comments: { [ON.id]: { state: "pending" } }, unverified: { code: "forbidden" } },
    });
    expect(h.records.get(ARTIFACT)).toEqual(before);
    expect(await h.poster.remove({ sessionId: SESSION_ID, commentId: ON.id })).toEqual({
      ok: false,
      failure: { code: "forbidden" },
    });
    expect(h.records.get(ARTIFACT)).toEqual(before);
    expect(h.github.names()).not.toContain("DeletePendingComment");
  });

  it("finds a lost thread by the review's own line numbers after the head moved", async () => {
    const h = harness({ github: fakeGitHub({ threads: ["landedLost"], drift: 5 }) });
    expect(await h.ask([ON])).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "posted" } } },
    });
    await h.ask([ON]);
    expect(h.github.state.reviews.get("PRR_review1")?.comments).toHaveLength(1);
  });

  it("does not take a comment on the other side of the diff for this one", async () => {
    const github = fakeGitHub();
    const left = comment("44444444-4444-4444-8444-444444444444", {
      side: "deletions",
      startLine: 1,
      endLine: 1,
    });
    const body = postableComment(left, {
      includeEvidence: false,
      references: {
        kind: "github",
        owner: "octocat",
        repo: "Hello-World",
        sha: SHA_HEAD,
        absentAtHead: new Set(),
      },
    });
    github.state.reviews.set("PRR_mine", {
      commit: SHA_HEAD,
      viewer: true,
      state: "PENDING",
      comments: [
        {
          id: "PRRC_right",
          path: "README",
          line: 1,
          startLine: null,
          side: "RIGHT",
          startSide: null,
          body: body ?? "",
        },
      ],
    });
    const h = harness({ comments: [left], github });
    expect(await h.ask([left])).toMatchObject({
      ok: true,
      value: { outcomes: { [left.id]: { kind: "posted" } } },
    });
  });

  it("stops at a review submitted mid-batch, recording what went with it", async () => {
    const h = harness({
      comments: [ON, ALSO, THIRD],
      github: fakeGitHub({ submitBeforeThread: 2 }),
    });
    expect(await h.ask([ON, ALSO, THIRD])).toMatchObject({
      ok: true,
      value: {
        outcomes: {
          [ON.id]: { kind: "posted" },
          [ALSO.id]: { kind: "failed", failure: { code: "submittedMeanwhile" } },
          [THIRD.id]: { kind: "skipped", because: { code: "submittedMeanwhile" } },
        },
        stoppedBy: { code: "submittedMeanwhile" },
      },
    });
    expect(h.records.get(ARTIFACT)?.comments[commentFingerprint(ALSO)]?.state).toBe("submitted");
  });

  it("stops the batch at UNPROCESSABLE, which a no-longer-pending review can answer", async () => {
    const h = harness({ github: fakeGitHub({ threads: ["unprocessable"] }) });
    expect(await h.ask([ON, ALSO])).toMatchObject({
      ok: true,
      value: {
        outcomes: {
          [ON.id]: { kind: "failed", failure: { code: "unprocessable" } },
          [ALSO.id]: { kind: "skipped", because: { code: "unprocessable" } },
        },
        stoppedBy: { code: "unprocessable" },
      },
    });
  });

  it("records a digest of the text that went", async () => {
    const h = harness();
    await h.ask([ON]);
    expect(h.records.get(ARTIFACT)?.comments[commentFingerprint(ON)]?.postable).toBe(
      postableDigest(ON.postable ?? ""),
    );
  });

  it("records where GitHub put each comment it made, and answers it with the comment's state", async () => {
    const h = harness();
    const answer = await h.ask([ON]);
    const recorded = h.records.get(ARTIFACT)?.comments[commentFingerprint(ON)];
    expect(recorded?.url).toBe(commentUrlOf(recorded?.commentId ?? ""));
    expect(answer.ok && answer.value.state.comments[ON.id]).toEqual({
      state: "pending",
      postable: postableDigest(ON.postable ?? ""),
      url: commentUrlOf(recorded?.commentId ?? ""),
    });
  });

  it("says what stopped a batch, on the answer and on each comment it did not reach", async () => {
    const h = harness({ github: fakeGitHub({ threads: ["lost"] }) });
    expect(await h.ask([ON, ALSO])).toMatchObject({
      ok: true,
      value: {
        outcomes: { [ALSO.id]: { kind: "skipped", because: { code: "network" } } },
        stoppedBy: { code: "network" },
      },
    });
  });

  it("leaves a second between thread mutations", async () => {
    const h = harness({ comments: [ON, ALSO, THIRD] });
    await h.ask([ON, ALSO, THIRD]);
    expect(h.pause.mock.calls).toEqual([[PACE_MS], [PACE_MS]]);
    expect(PACE_MS).toBe(1000);
  });

  it("refuses to add to a pending review holding more than it reads back", async () => {
    const github = fakeGitHub({ overflowing: true });
    github.state.reviews.set("PRR_mine", {
      commit: SHA_HEAD,
      viewer: true,
      state: "PENDING",
      comments: [],
    });
    const h = harness({ github });
    expect(await h.ask([ON])).toEqual({ ok: false, failure: { code: "pendingReviewFull" } });
    expect(h.github.names()).toEqual(["PendingReview"]);
  });

  it("refuses to post over a record it cannot read, asking GitHub nothing", async () => {
    const h = harness({ unreadable: true });
    expect(await h.ask([ON])).toEqual({ ok: false, failure: { code: "recordUnreadable" } });
    expect(await h.poster.remove({ sessionId: SESSION_ID, commentId: ON.id })).toEqual({
      ok: false,
      failure: { code: "recordUnreadable" },
    });
    expect(h.github.fake.calls).toEqual([]);
  });

  it("refuses to post, submit or remove while the app is exposed", async () => {
    const h = harness({ exposedBy: ["remote-debugging-port"] });
    expect(await h.ask([ON])).toEqual({ ok: false, failure: { code: "debuggingEnabled" } });
    expect(await h.submit([ON], "approve")).toEqual({
      ok: false,
      failure: { code: "debuggingEnabled" },
    });
    expect(await h.poster.remove({ sessionId: SESSION_ID, commentId: ON.id })).toEqual({
      ok: false,
      failure: { code: "debuggingEnabled" },
    });
    expect(h.github.fake.calls).toEqual([]);
  });

  it("refuses a body past GitHub's limit before any write", async () => {
    const long = comment("55555555-5555-4555-8555-555555555555", { postable: "x".repeat(65_537) });
    const h = harness({ comments: [long] });
    expect(await h.ask([long])).toMatchObject({
      ok: true,
      value: { outcomes: { [long.id]: { kind: "failed", failure: { code: "bodyTooLong" } } } },
    });
    expect(h.github.names()).toEqual([]);
  });

  it("asks again when the head moved again after the reader accepted the first move", async () => {
    const h = harness({ github: fakeGitHub({ head: SHA_OTHER }) });
    expect(await h.ask([ON])).toMatchObject({ failure: { code: "headMoved", head: SHA_OTHER } });
    const later = "3".repeat(40);
    h.github.state.head = later;
    expect(await h.ask([ON], SHA_OTHER)).toEqual({
      ok: false,
      failure: { code: "headMoved", head: later },
    });
    expect(h.github.names()).toEqual([]);
  });
});
