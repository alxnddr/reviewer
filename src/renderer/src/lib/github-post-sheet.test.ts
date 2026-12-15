import { describe, expect, it } from "vitest";
import { NO_DISCARDS, withDiscard } from "../../../shared/comment-discard";
import { postableDigest, POST_BATCH_MAX } from "../../../shared/github-posting";
import type { Comment } from "../../../shared/review";
import type { GitHubCheckState } from "./github-links";
import { afterPost, NO_POSTING, type PostingState } from "./github-posting";
import {
  conversationNote,
  postAllBatch,
  postBatchLabel,
  postSheet,
  rowsIn,
  type PostSheet,
  type PostSheetInput,
} from "./github-post-sheet";

function comment(id: string, postableText: string | null = "For the author."): Comment {
  return {
    id,
    file: "a.ts",
    side: "additions",
    startLine: 1,
    endLine: 1,
    body: "finding",
    ...(postableText === null ? {} : { postable: postableText }),
  };
}

const BARE = comment("cccccccc-cccc-4ccc-8ccc-cccccccccccc", null);
const BLANK = comment("dddddddd-dddd-4ddd-8ddd-dddddddddddd", "   ");

describe("the Post to GitHub sheet", () => {
  const [ONE, TWO, THREE, FOUR] = ["one", "two", "three", "four"].map((body, i) => ({
    ...comment(`eeeeeee${i}-eeee-4eee-8eee-eeeeeeeeeeee`),
    body,
    startLine: i + 1,
    endLine: i + 1,
  }));
  if (ONE === undefined || TWO === undefined || THREE === undefined || FOUR === undefined) {
    throw new Error("four comments");
  }

  const sheetOf = (overrides: Partial<PostSheetInput> = {}) =>
    postSheet({
      comments: [ONE, TWO, THREE, FOUR],
      posting: NO_POSTING,
      check: null,
      discards: NO_DISCARDS,
      conversations: null,
      canPostHere: true,
      ...overrides,
    });

  const groups = (sheet: PostSheet): [string, string][] =>
    sheet.rows.map((row) => [row.group, row.comment.id]);

  const postedAs = (ids: readonly string[], before: PostingState = NO_POSTING): PostingState =>
    afterPost({ ...before, busy: true }, ids, {
      ok: true,
      value: {
        outcomes: Object.fromEntries(ids.map((id) => [id, { kind: "posted" } as const])),
        state: {
          comments: {
            ...before.posted?.comments,
            ...Object.fromEntries(
              ids.map((id) => [id, { state: "pending" as const, postable: null, url: null }]),
            ),
          },
          unverified: null,
        },
        stoppedBy: null,
      },
    });

  it("lists every comment with text for the author, in the review's order, and nothing else", () => {
    const sheet = sheetOf({ comments: [ONE, BARE, TWO, BLANK] });
    expect(groups(sheet)).toEqual([
      ["ready", ONE.id],
      ["ready", TWO.id],
    ]);
    expect(sheet.batch).toEqual([ONE, TWO]);
    expect(sheet.readyCount).toBe(2);
  });

  it("is what the primary button sends: its Ready group, by construction", () => {
    const sheet = sheetOf({ discards: withDiscard(NO_DISCARDS, TWO, { note: null }) });
    expect(sheet.batch).toEqual(rowsIn(sheet.rows, "ready").map((row) => row.comment));
    expect(postAllBatch(sheet.rows)).toEqual(sheet.batch);
  });

  it("holds back what the reader discarded, with a note or without", () => {
    let discards = withDiscard(NO_DISCARDS, ONE, { note: null });
    discards = withDiscard(discards, TWO, { note: "Not worth raising." });
    const sheet = sheetOf({ discards });
    expect(rowsIn(sheet.rows, "heldBack").map((row) => row.comment.id)).toEqual([ONE.id, TWO.id]);
    expect(sheet.batch.map((c) => c.id)).toEqual([THREE.id, FOUR.id]);
    expect(rowsIn(sheet.rows, "heldBack").every((row) => row.actions.join() === "include")).toBe(
      true,
    );
  });

  it("moves a comment from Ready to On GitHub once it is posted", () => {
    const after = sheetOf({ posting: postedAs([TWO.id]) });
    expect(groups(after)).toEqual([
      ["ready", ONE.id],
      ["onGitHub", TWO.id],
      ["ready", THREE.id],
      ["ready", FOUR.id],
    ]);
    expect(after.pending).toBe(1);
    expect(rowsIn(after.rows, "onGitHub")[0]?.actions).toEqual(["removeDraft"]);
  });

  it("posts one, then sends only the rest: nothing is offered twice", () => {
    const one = postedAs([ONE.id]);
    const rest = sheetOf({ posting: one }).batch.map((c) => c.id);
    expect(rest).toEqual([TWO.id, THREE.id, FOUR.id]);
    const all = postedAs(rest, one);
    const sheet = sheetOf({ posting: all });
    expect(sheet.batch).toEqual([]);
    expect(sheet.readyCount).toBe(0);
    expect(sheet.pending).toBe(4);
    expect(rowsIn(sheet.rows, "onGitHub").map((row) => row.comment.id)).toEqual([
      ONE.id,
      TWO.id,
      THREE.id,
      FOUR.id,
    ]);
  });

  it("includes a held-back comment again once it is restored, and only it", () => {
    const held = withDiscard(NO_DISCARDS, THREE, { note: null });
    const posting = postedAs([ONE.id, TWO.id, FOUR.id]);
    expect(sheetOf({ discards: held, posting }).batch).toEqual([]);
    const included = withDiscard(held, THREE, null);
    expect(sheetOf({ discards: included, posting }).batch).toEqual([THREE]);
  });

  it("says a pending comment was edited after it went, and offers to remove the draft", () => {
    const posting: PostingState = {
      ...NO_POSTING,
      posted: {
        comments: {
          [ONE.id]: { state: "pending", postable: postableDigest("Before the edit."), url: null },
        },
        unverified: null,
      },
    };
    const [row] = rowsIn(sheetOf({ posting }).rows, "onGitHub");
    expect(row).toEqual({
      group: "onGitHub",
      comment: ONE,
      state: "pending",
      url: null,
      edited: true,
      actions: ["removeDraft"],
    });
  });

  it("offers nothing on a submitted comment", () => {
    const url = "https://github.com/Acme/widget/pull/7#discussion_r1";
    const posting: PostingState = {
      ...NO_POSTING,
      posted: {
        comments: { [ONE.id]: { state: "submitted", postable: null, url } },
        unverified: null,
      },
    };
    const [row] = rowsIn(sheetOf({ posting }).rows, "onGitHub");
    expect(row).toMatchObject({ state: "submitted", url, actions: [] });
  });

  it("cannot post a comment outside GitHub's diff, whether the check said so or GitHub refused it", () => {
    const outsideTwo: GitHubCheckState = {
      status: "checked",
      check: { kind: "compared", head: "a".repeat(40), outside: [TWO.id] },
      staleBecause: null,
    };
    const refusedThree: PostingState = {
      ...NO_POSTING,
      outcomes: { [THREE.id]: { kind: "failed", failure: { code: "lineNotInDiff" } } },
    };
    const sheet = sheetOf({ check: outsideTwo, posting: refusedThree });
    expect(rowsIn(sheet.rows, "cannotPost")).toEqual([
      { group: "cannotPost", comment: TWO, actions: [] },
      { group: "cannotPost", comment: THREE, actions: [] },
    ]);
    expect(sheet.batch).toEqual([ONE, FOUR]);
  });

  it("keeps a comment whose post failed for another reason ready, with what stopped it", () => {
    const failed = { kind: "failed", failure: { code: "network" } } as const;
    const posting: PostingState = { ...NO_POSTING, outcomes: { [ONE.id]: failed } };
    const [row] = rowsIn(sheetOf({ posting }).rows, "ready");
    expect(row).toMatchObject({ comment: ONE, lastFailure: failed, actions: ["holdBack", "post"] });
    expect(sheetOf({ posting }).batch[0]).toBe(ONE);
  });

  it("lists every row but offers no Post or Remove draft where the window cannot post", () => {
    const posting = postedAs([ONE.id]);
    const sheet = sheetOf({ posting, canPostHere: false });
    expect(sheet.rows.map((row) => [row.group, row.actions])).toEqual([
      ["onGitHub", []],
      ["ready", ["holdBack"]],
      ["ready", ["holdBack"]],
      ["ready", ["holdBack"]],
    ]);
  });

  it("sends one post's worth at a time, and says how many of how many", () => {
    const many = Array.from({ length: POST_BATCH_MAX + 30 }, (_, i) =>
      comment(`0000000${i % 10}-0000-4000-8000-${String(i).padStart(12, "0")}`),
    );
    const sheet = sheetOf({ comments: many });
    expect(sheet.batch).toHaveLength(POST_BATCH_MAX);
    expect(sheet.readyCount).toBe(POST_BATCH_MAX + 30);
    expect(postBatchLabel(sheet.batch.length, sheet.readyCount)).toBe(
      `Post ${POST_BATCH_MAX} of ${POST_BATCH_MAX + 30}`,
    );
    expect(postBatchLabel(3, 3)).toBe("Post 3 as drafts");
    expect(postBatchLabel(1, 1)).toBe("Post 1 as a draft");
  });

  it("names other people's open conversations on a row's lines", () => {
    const reviewedHead = "a".repeat(40);
    const thread = (line: number, author: string) => ({
      path: "a.ts",
      side: "RIGHT" as const,
      resolved: false,
      outdated: false,
      lines: { start: line, end: line },
      original: null,
      author,
      bot: false,
      url: `https://github.com/Acme/widget/pull/7#discussion_r${line}`,
    });
    const sheet = sheetOf({
      conversations: {
        threads: [thread(2, "lee"), thread(2, "kim"), thread(4, "me")],
        head: reviewedHead,
        reviewedHead,
        me: "me",
      },
    });
    const notes = sheet.rows.map((row) =>
      row.group === "ready" ? conversationNote(row.conversations) : null,
    );
    expect(notes).toEqual([
      null,
      { text: "lee and kim have open conversations here", url: thread(2, "lee").url },
      null,
      { text: "You have an open conversation here", url: thread(4, "me").url },
    ]);
    expect(conversationNote([{ label: "a.ts:2", author: "lee", url: null }])).toEqual({
      text: "lee has an open conversation here",
      url: null,
    });
  });
});
