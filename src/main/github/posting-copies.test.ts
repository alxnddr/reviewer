import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commentFingerprint } from "../../shared/fingerprint";
import { postableDigest } from "../../shared/github-posting";
import { createGitHubClient } from "./client";
import { createPoster } from "./posting";
import { createProgressStore } from "../review/progress";
import { commentUrlOf } from "../../../test-support/posting/github-fixture";
import {
  ALSO,
  ARTIFACT,
  authOf,
  harness,
  NONE,
  OFF,
  ON,
  SESSION_ID,
  session,
} from "../../../test-support/posting/poster-fixture";

const storeDirs: string[] = [];
afterEach(() => {
  for (const dir of storeDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("another copy of the review", () => {
  const COPY = "/reviews/hello.reviewer";

  it("refuses from the copy a comment submitted from the original, though its own record is empty", async () => {
    const h = harness();
    await h.ask([ON]);
    const review = h.github.state.reviews.get("PRR_review1");
    if (review !== undefined) {
      review.state = "COMMENTED";
    }
    await h.poster.posted(SESSION_ID);
    h.openCopyAt(COPY);
    const threads = (): number =>
      h.github.names().filter((name) => name === "AddPendingThread").length;
    const before = threads();

    expect(await h.ask([ON])).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "failed", failure: { code: "alreadySubmitted" } } } },
    });
    expect(threads()).toBe(before);
  });

  it("finds from the copy a draft the original posted and the reader then edited on GitHub", async () => {
    const h = harness();
    await h.ask([ON]);
    const draft = h.github.state.reviews.get("PRR_review1")?.comments[0];
    if (draft !== undefined) {
      draft.body = "Reworded on GitHub.";
    }
    h.openCopyAt(COPY);

    expect(await h.ask([ON])).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "alreadyPending" } } },
    });
    expect(h.github.names().filter((name) => name === "AddPendingThread")).toHaveLength(1);
  });

  it("shows the copy's cards as posted from the original's record", async () => {
    const h = harness();
    await h.ask([ON]);
    h.openCopyAt(COPY);

    expect(await h.poster.posted(SESSION_ID)).toMatchObject({
      ok: true,
      value: { comments: { [ON.id]: { state: "pending" } }, unverified: null },
    });
  });

  it("posts nothing from the copy for a comment the original recorded in a review GitHub will not say anything about", async () => {
    const h = harness();
    await h.ask([ON]);
    h.github.state.reviews.delete("PRR_review1");
    h.github.state.forbidNodes = true;
    h.openCopyAt(COPY);

    expect(await h.ask([ON])).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "failed", failure: { code: "forbidden" } } } },
    });
    expect(h.github.names().filter((name) => name === "AddPendingThread")).toHaveLength(1);
  });

  it("through the real progress store, copy B's Post all posts nothing copy A recorded", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reviewer-posted-"));
    storeDirs.push(dir);
    const store = createProgressStore(join(dir, "progress"));
    const h = harness({ store });
    const threads = (): number =>
      h.github.names().filter((name) => name === "AddPendingThread").length;
    await h.ask([ON, ALSO]);
    expect(threads()).toBe(2);
    const draft = h.github.state.reviews.get("PRR_review1")?.comments[0];
    if (draft !== undefined) {
      draft.body = "Reworded on GitHub.";
    }
    h.openCopyAt(COPY);
    expect(await store.readPosted(COPY)).toEqual({ ok: true, record: null });

    expect(await h.ask([ON, ALSO])).toMatchObject({
      ok: true,
      value: {
        outcomes: { [ON.id]: { kind: "alreadyPending" }, [ALSO.id]: { kind: "alreadyPending" } },
      },
    });
    expect(threads()).toBe(2);

    const review = h.github.state.reviews.get("PRR_review1");
    if (review !== undefined) {
      review.state = "COMMENTED";
    }
    await h.poster.posted(SESSION_ID);
    h.openCopyAt("/reviews/third.reviewer");
    expect(await h.ask([ON, ALSO])).toMatchObject({
      ok: true,
      value: {
        outcomes: {
          [ON.id]: { kind: "failed", failure: { code: "alreadySubmitted" } },
          [ALSO.id]: { kind: "failed", failure: { code: "alreadySubmitted" } },
        },
      },
    });
    expect(threads()).toBe(2);
  });

  it("takes nothing from a record of another pull request or another reviewed commit", async () => {
    const h = harness();
    await h.ask([ON]);
    const original = h.records.get(ARTIFACT);
    if (original !== undefined) {
      h.records.set(ARTIFACT, { ...original, reviewedHead: "f".repeat(40) });
    }
    h.openCopyAt(COPY);

    expect(await h.ask([ON])).toMatchObject({
      ok: true,
      value: { outcomes: { [ON.id]: { kind: "alreadyPending" } } },
    });
    expect(h.records.get(COPY)?.comments[commentFingerprint(ON)]?.threadId).toBeNull();
  });
});

describe("re-reading what was posted", () => {
  it("asks GitHub nothing when nothing is recorded", async () => {
    const h = harness();
    expect(await h.poster.posted(SESSION_ID)).toEqual({
      ok: true,
      value: { comments: {}, unverified: null },
    });
    expect(h.github.fake.calls).toEqual([]);
  });

  it("resets comments of a review discarded on GitHub to not posted, in one request", async () => {
    const h = harness();
    await h.ask([ON, ALSO]);
    h.github.state.reviews.clear();
    const before = h.github.fake.calls.length;
    expect(await h.poster.posted(SESSION_ID)).toEqual({
      ok: true,
      value: { comments: {}, unverified: null },
    });
    expect(h.github.fake.calls.length - before).toBe(1);
    expect(h.records.get(ARTIFACT)?.comments).toEqual({});
  });

  it("shows a submitted review's comments as submitted", async () => {
    const h = harness();
    await h.ask([ON]);
    const review = h.github.state.reviews.get("PRR_review1");
    if (review !== undefined) {
      review.state = "APPROVED";
    }
    expect(await h.poster.posted(SESSION_ID)).toMatchObject({
      ok: true,
      value: { comments: { [ON.id]: { state: "submitted" } } },
    });
  });

  it("drops a draft deleted on GitHub, keeping the rest", async () => {
    const h = harness();
    await h.ask([ON, ALSO]);
    const review = h.github.state.reviews.get("PRR_review1");
    if (review !== undefined) {
      review.comments = review.comments.slice(1);
    }
    expect(await h.poster.posted(SESSION_ID)).toMatchObject({
      ok: true,
      value: { comments: { [ALSO.id]: { state: "pending" } } },
    });
  });

  it("answers the record unverified without a token", async () => {
    const h = harness();
    await h.ask([ON]);
    const withoutToken = createPoster({
      client: createGitHubClient({ transport: h.github.fake.transport, userAgent: "t" }),
      authFor: authOf(false),
      readPullRequest: () => Promise.reject(new Error("not asked")),
      indexAt: () => Promise.reject(new Error("not asked")),
      findSession: () => session([ON, ALSO, OFF, NONE]),
      records: {
        read: (path) => Promise.resolve({ ok: true, record: h.records.get(path) ?? null }),
        write: () => Promise.resolve(true),
        elsewhere: () => Promise.resolve({}),
      },
      includeEvidence: () => false,
      exposedBy: () => [],
    });
    const before = h.github.fake.calls.length;
    const recorded = h.records.get(ARTIFACT)?.comments[commentFingerprint(ON)];
    expect(await withoutToken.posted(SESSION_ID)).toEqual({
      ok: true,
      value: {
        comments: {
          [ON.id]: {
            state: "pending",
            postable: postableDigest(ON.postable ?? ""),
            url: commentUrlOf(recorded?.commentId ?? ""),
          },
        },
        unverified: { code: "noToken" },
      },
    });
    expect(h.github.fake.calls.length).toBe(before);
  });
});

describe("removing a pending draft", () => {
  it("deletes a pending draft of the reader's and forgets it", async () => {
    const h = harness();
    await h.ask([ON]);
    expect(await h.poster.remove({ sessionId: SESSION_ID, commentId: ON.id })).toEqual({
      ok: true,
      value: { comments: {}, unverified: null },
    });
    expect(h.github.names().slice(-2)).toEqual(["CommentState", "DeletePendingComment"]);
    expect(h.github.state.reviews.get("PRR_review1")?.comments).toEqual([]);
  });

  it("never deletes a comment that went out with a submitted review", async () => {
    const h = harness();
    await h.ask([ON]);
    const review = h.github.state.reviews.get("PRR_review1");
    if (review !== undefined) {
      review.state = "COMMENTED";
    }
    expect(await h.poster.remove({ sessionId: SESSION_ID, commentId: ON.id })).toEqual({
      ok: false,
      failure: { code: "notPending" },
    });
    expect(h.github.names()).not.toContain("DeletePendingComment");
    expect(h.records.get(ARTIFACT)?.comments[commentFingerprint(ON)]?.state).toBe("submitted");
  });

  it("refuses a comment that is not recorded as pending, asking GitHub nothing", async () => {
    const h = harness();
    expect(await h.poster.remove({ sessionId: SESSION_ID, commentId: ON.id })).toEqual({
      ok: false,
      failure: { code: "notPending" },
    });
    expect(h.github.fake.calls).toEqual([]);
  });
});
