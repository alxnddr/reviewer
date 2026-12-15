import { describe, expect, it, vi } from "vitest";
import { type ReviewLayer } from "../../../../shared/review";
import { commentFingerprint } from "../../../../shared/fingerprint";
import { discardOf } from "../../../../shared/comment-discard";
import { makeBridge } from "../__fixtures__/bridge";
import { WRITE_BACK_DEBOUNCE_MS } from "../review";
import {
  ID_A,
  ID_C,
  store,
  active,
  slice,
  patchActive,
  giveAgentPostable,
  openFixtureRepo,
  storedSession,
  hydrateWith,
  freshStorePerTest,
} from "../__fixtures__/review-store";

freshStorePerTest();

describe("comment curation", () => {
  const ANCHOR = { file: "added.txt", side: "additions", startLine: 1, endLine: 2 } as const;

  it("addComment stamps app identity, stores the body, and schedules a write-back carrying it", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    store.getState().addComment(ANCHOR, "  needs a guard  ");

    const [added] = active().comments;
    expect(added?.body).toBe("needs a guard");
    expect(added?.file).toBe("added.txt");
    expect(added?.id).toMatch(/^[0-9a-f-]{36}$/u);

    expect(bridge.updateSession).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).toHaveBeenCalledWith(
      expect.objectContaining({ comments: [added] }),
    );
  });

  it("a discard with a note persists the note by fingerprint, and Restore clears it", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(ANCHOR, "needs a guard");
    const comment = active().comments[0];

    store.getState().discardFinding(comment?.id ?? "", "  Callers already check.  ");

    expect(discardOf(active().discards, comment!)).toEqual({ note: "Callers already check." });
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).toHaveBeenLastCalledWith(
      expect.objectContaining({
        resolvedComments: { [commentFingerprint(comment!)]: { note: "Callers already check." } },
        comments: [comment],
      }),
    );

    store.getState().setCommentDiscard(comment?.id ?? "", null);

    expect(discardOf(active().discards, comment!)).toBeNull();
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ resolvedComments: {} }),
    );
  });

  it("discarding again with the same note writes nothing at all", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(ANCHOR, "needs a guard");
    const id = active().comments[0]?.id ?? "";
    store.getState().setCommentDiscard(id, { note: null });
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    const writes = vi.mocked(bridge.updateSession).mock.calls.length;

    store.getState().setCommentDiscard(id, { note: null });

    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(vi.mocked(bridge.updateSession).mock.calls.length).toBe(writes);
  });

  it("a discard of a comment this session does not carry is a no-op", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    store.getState().setCommentDiscard("00000000-0000-4000-8000-00000000dead", { note: null });

    expect(active().discards.size).toBe(0);
    store.getState().flushWriteBacks();
    expect(bridge.updateSession).not.toHaveBeenCalled();
  });

  it("editing a comment's body drops its mark, and the dropped mark is not persisted", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(ANCHOR, "first");
    const before = active().comments[0];
    store.getState().setCommentDiscard(before?.id ?? "", { note: null });

    store.getState().editComment(before?.id ?? "", "body", "second");

    const after = active().comments[0];
    expect(discardOf(active().discards, after!)).toBeNull();
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ resolvedComments: {} }),
    );
  });

  it("addComment refuses an empty body — a comment is never stored bodyless", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    store.getState().addComment(ANCHOR, "   ");

    expect(active().comments).toHaveLength(0);
    store.getState().flushWriteBacks();
    expect(bridge.updateSession).not.toHaveBeenCalled();
  });

  it("editComment rewrites the body while keeping identity, and persists", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(ANCHOR, "first");
    const original = active().comments[0];

    store.getState().editComment(original?.id ?? "", "body", "second");

    const edited = active().comments[0];
    expect(edited?.body).toBe("second");
    expect(edited?.id).toBe(original?.id);

    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ comments: [edited] }),
    );
  });

  it("editComment with an empty body is a no-op, never an empty-body write", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(ANCHOR, "keep me");

    store.getState().editComment(active().comments[0]?.id ?? "", "body", "  ");

    expect(active().comments[0]?.body).toBe("keep me");
  });

  it("editComment refines the agent's postable, keeping identity, and persists", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(ANCHOR, "the finding");
    giveAgentPostable(active().comments[0]?.id ?? "", "for the author");
    const original = active().comments[0];

    store.getState().editComment(original?.id ?? "", "postable", "  for the author, kindly  ");

    const edited = active().comments[0];
    expect(edited).toEqual({ ...original, postable: "for the author, kindly" });
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ comments: [edited] }),
    );
  });

  it("editComment never starts a postable — a comment the agent wrote none for is not for posting", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(ANCHOR, "the finding");
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    vi.mocked(bridge.updateSession).mockClear();
    const before = active().comments[0];

    store.getState().editComment(before?.id ?? "", "postable", "the body, saved for the author");

    expect(active().comments[0]).toBe(before);
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).not.toHaveBeenCalled();

    giveAgentPostable(before?.id ?? "", "   ");
    store.getState().editComment(before?.id ?? "", "postable", "filled in");
    expect(active().comments[0]?.postable).toBe("   ");
  });

  it("editComment with an empty postable removes the key, persists it, and keeps the body", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(ANCHOR, "the finding");
    const id = active().comments[0]?.id ?? "";
    giveAgentPostable(id, "for the author");

    store.getState().editComment(id, "postable", "  \n ");

    const removed = active().comments[0];
    expect(removed?.body).toBe("the finding");
    expect(removed === undefined ? true : "postable" in removed).toBe(false);
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ comments: [removed] }),
    );

    vi.mocked(bridge.updateSession).mockClear();
    store.getState().editComment(id, "postable", "");
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).not.toHaveBeenCalled();
  });

  it("editing a comment's postable keeps its mark — the same finding, worded for the author", async () => {
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(ANCHOR, "the finding");
    giveAgentPostable(active().comments[0]?.id ?? "", "for the author");
    const before = active().comments[0];
    store.getState().setCommentDiscard(before?.id ?? "", { note: null });

    store.getState().editComment(before?.id ?? "", "postable", "for the author, kindly");

    expect(discardOf(active().discards, active().comments[0]!)).toEqual({ note: null });
  });

  it("discardComment removes the comment, leaving no trace, and persists the removal", async () => {
    vi.useFakeTimers();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(ANCHOR, "temporary");
    const target = active().comments[0];

    store.getState().discardComment(target?.id ?? "");

    expect(active().comments).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ comments: [] }),
    );
  });

  it("a comment survives a quit-and-relaunch: the persisted body hydrates back onto its slice", async () => {
    const persisted = {
      file: "added.txt",
      side: "additions" as const,
      startLine: 1,
      endLine: 2,
      body: "restored on its line",
      id: ID_C,
    };
    const bridge = makeBridge({});
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a", { comments: [persisted] })],
      activeSessionId: ID_A,
    });

    expect(slice(ID_A).comments).toEqual([persisted]);
  });
});

describe("copying comments as a prompt", () => {
  const GREET_ANCHOR = {
    file: "greet.ts",
    side: "additions",
    startLine: 5,
    endLine: 6,
  } as const;
  const NOTES_ANCHOR = { file: "notes.txt", side: "additions", startLine: 2, endLine: 2 } as const;

  function stubClipboard(writeText = vi.fn().mockResolvedValue(undefined)): typeof writeText {
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    return writeText;
  }

  it("copies one comment with its anchor and its anchored code, and records the copy", async () => {
    const writeText = stubClipboard();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(GREET_ANCHOR, "why not take a formatter?");
    const target = active().comments[0];

    await expect(store.getState().copyCommentPrompt(target?.id ?? "")).resolves.toBe(true);

    const payload = writeText.mock.calls[0]?.[0];
    expect(payload).toContain("Fix this code review comment.");
    expect(payload).toContain("### `greet.ts:5-6`");
    expect(payload).toContain("why not take a formatter?");
    expect(payload).toContain("  return greet(name).toUpperCase();");
    expect(store.getState().promptCopy).toEqual({
      scope: "comment",
      commentId: target?.id,
      nonce: expect.any(Number),
    });
  });

  it("advances the nonce on a repeat, so copying the same comment twice flashes twice", async () => {
    stubClipboard();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(GREET_ANCHOR, "again");
    const id = active().comments[0]?.id ?? "";

    await store.getState().copyCommentPrompt(id);
    const first = store.getState().promptCopy;
    await store.getState().copyCommentPrompt(id);

    expect(store.getState().promptCopy).not.toEqual(first);
  });

  it("copyActiveCommentPrompt aims at the comment the reader is on", async () => {
    const writeText = stubClipboard();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(GREET_ANCHOR, "first comment");
    store.getState().addComment(NOTES_ANCHOR, "second comment");
    const second = active().comments[1];
    store.getState().focusComment(second?.id ?? "");

    await expect(store.getState().copyActiveCommentPrompt()).resolves.toBe(true);

    expect(writeText.mock.calls[0]?.[0]).toContain("second comment");
  });

  it("copyActiveCommentPrompt with nothing focused copies nothing and claims nothing", async () => {
    const writeText = stubClipboard();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(GREET_ANCHOR, "unfocused");

    await expect(store.getState().copyActiveCommentPrompt()).resolves.toBe(false);

    expect(writeText).not.toHaveBeenCalled();
    expect(store.getState().promptCopy).toBeNull();
  });

  it("copies every comment in the review, including ones the soloed layer hides", async () => {
    const writeText = stubClipboard();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(GREET_ANCHOR, "in the soloed layer");
    store.getState().addComment(NOTES_ANCHOR, "outside it");
    const layers: ReviewLayer[] = [
      {
        id: "greet",
        label: "Greeting",
        ranges: [{ file: "greet.ts", side: "additions", startLine: 1, endLine: 7 }],
      },
    ];
    patchActive({ layers });
    store.getState().setActiveLayer("greet");

    await expect(store.getState().copyAllCommentsPrompt()).resolves.toBe(true);

    const payload = writeText.mock.calls[0]?.[0];
    expect(payload).toContain("2 comments from a code review of");
    expect(payload).toContain("in the soloed layer");
    expect(payload).toContain("outside it");
    expect(payload).toContain("## Greeting");
    expect(payload).toContain("## Other comments");
    expect(store.getState().promptCopy).toEqual({
      scope: "all",
      nonce: expect.any(Number),
    });
  });

  it("names no refs for a plain repo session the reader commented on themselves", async () => {
    const writeText = stubClipboard();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(GREET_ANCHOR, "mine");

    await store.getState().copyAllCommentsPrompt();

    expect(writeText.mock.calls[0]?.[0]).toContain("1 comment from a code review of `repo`.");
  });

  it("copies the open comments, and the whole review when asked", async () => {
    const writeText = stubClipboard();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(GREET_ANCHOR, "still open");
    store.getState().addComment(NOTES_ANCHOR, "already fixed");
    const done = active().comments[1];
    store.getState().setCommentDiscard(done?.id ?? "", { note: null });

    await expect(store.getState().copyAllCommentsPrompt()).resolves.toBe(true);
    const open = writeText.mock.calls[0]?.[0];
    expect(open).toContain("still open");
    expect(open).not.toContain("already fixed");
    expect(open).toContain("1 further comment the reader discarded");

    await expect(store.getState().copyAllCommentsPrompt({ includeDiscarded: true })).resolves.toBe(
      true,
    );
    expect(writeText.mock.calls[1]?.[0]).toContain("already fixed");
  });

  it("copies nothing from a review whose every comment is marked", async () => {
    const writeText = stubClipboard();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(GREET_ANCHOR, "only one");
    store.getState().setCommentDiscard(active().comments[0]?.id ?? "", { note: null });

    await expect(store.getState().copyAllCommentsPrompt()).resolves.toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies nothing from a review with no comments", async () => {
    const writeText = stubClipboard();
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);

    await expect(store.getState().copyAllCommentsPrompt()).resolves.toBe(false);

    expect(writeText).not.toHaveBeenCalled();
  });

  it("records nothing when the clipboard refuses — no check for a copy that did not happen", async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error("denied")));
    const bridge = makeBridge({});
    await openFixtureRepo(bridge);
    store.getState().addComment(GREET_ANCHOR, "never landed");

    await expect(store.getState().copyCommentPrompt(active().comments[0]?.id ?? "")).resolves.toBe(
      false,
    );

    expect(store.getState().promptCopy).toBeNull();
  });
});
