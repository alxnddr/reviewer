import { describe, expect, it, vi } from "vitest";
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
