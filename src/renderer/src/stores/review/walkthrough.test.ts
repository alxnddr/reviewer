import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BranchName } from "../../../../shared/git";
import { type Comment, type ReviewLayer } from "../../../../shared/review";
import { MULTI_STATUS_PATCH } from "../../../../shared/diff/fixtures";
import { parsePatch } from "../../../../shared/diff/patch";
import { UNCOVERED_LAYER_ID } from "../../lib/coverage";
import { stubBridge, SESSION_ID } from "../__fixtures__/bridge";
import { createSessionSlice, WRITE_BACK_DEBOUNCE_MS, type SessionSlice } from "../review";
import {
  ID_A,
  ID_B,
  ID_C,
  DERIVED,
  store,
  active,
  patchActive,
  freshStorePerTest,
} from "../__fixtures__/review-store";

freshStorePerTest();

describe("useReviewStore.selectAdjacentFile", () => {
  beforeEach(() => {
    const files = parsePatch(MULTI_STATUS_PATCH, "test");
    const seeded = createSessionSlice(
      { id: SESSION_ID, repo: { path: "/repo", name: "repo" } },
      {
        ...DERIVED,
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: files[0]?.path ?? null,
      },
    );
    store.setState({
      boot: "ready",
      sessions: { [SESSION_ID]: seeded },
      activeSessionId: SESSION_ID,
      tabs: [{ kind: "session", id: SESSION_ID }],
    });
  });

  it("steps forward and back through the changed files", () => {
    store.getState().selectAdjacentFile(1);
    expect(active().selectedFilePath).toBe("doomed.txt");
    store.getState().selectAdjacentFile(-1);
    expect(active().selectedFilePath).toBe("added.txt");
  });

  it("clamps at both ends", () => {
    store.getState().selectAdjacentFile(-1);
    expect(active().selectedFilePath).toBe("added.txt");
    patchActive({ selectedFilePath: "notes.txt" });
    store.getState().selectAdjacentFile(1);
    expect(active().selectedFilePath).toBe("notes.txt");
  });

  it("ignores navigation while no diff is loaded", () => {
    patchActive({ diff: { phase: "loading" }, selectedFilePath: null });
    store.getState().selectAdjacentFile(1);
    expect(active().selectedFilePath).toBeNull();
  });

  it("steps only the visible (soloed) file set, like the comment walk", () => {
    const solo: ReviewLayer[] = [
      {
        id: "two-files",
        label: "Two files",
        summary: "greet and notes",
        ranges: [
          { file: "greet.ts", side: "additions", startLine: 1, endLine: 1 },
          { file: "notes.txt", side: "additions", startLine: 1, endLine: 1 },
        ],
      },
    ];
    patchActive({ layers: solo, selectedFilePath: "added.txt" });
    store.getState().setActiveLayer("two-files");
    store.getState().selectAdjacentFile(1);
    expect(active().selectedFilePath).toBe("greet.ts");
    store.getState().selectAdjacentFile(1);
    expect(active().selectedFilePath).toBe("notes.txt");
    store.getState().selectAdjacentFile(1);
    expect(active().selectedFilePath).toBe("notes.txt");
  });
});

describe("useReviewStore layer navigation", () => {
  const LAYERS: ReviewLayer[] = [
    {
      id: "layer-a",
      label: "Validation",
      summary: "Controller guards",
      ranges: [{ file: "added.txt", side: "additions", startLine: 1, endLine: 1 }],
    },
    {
      id: "layer-b",
      label: "Feature",
      summary: "New endpoint",
      ranges: [{ file: "notes.txt", side: "additions", startLine: 1, endLine: 1 }],
    },
    {
      id: "layer-c",
      label: "Cleanup",
      summary: "Dead code",
      ranges: [{ file: "doomed.txt", side: "deletions", startLine: 1, endLine: 1 }],
    },
  ];

  beforeEach(() => {
    const files = parsePatch(MULTI_STATUS_PATCH, "test");
    const seeded = createSessionSlice(
      { id: SESSION_ID, repo: { path: "/repo", name: "repo" } },
      {
        ...DERIVED,
        base: "main" as BranchName,
        head: "feature/x" as BranchName,
        selection: {
          kind: "branches",
          base: "main" as BranchName,
          head: "feature/x" as BranchName,
        },
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: "notes.txt",
        scrollTop: 640,
        layers: LAYERS,
      },
    );
    store.setState({
      boot: "ready",
      sessions: { [SESSION_ID]: seeded },
      activeSessionId: SESSION_ID,
      tabs: [{ kind: "session", id: SESSION_ID }],
    });
  });

  it("solos a layer and clears back to the full diff", () => {
    store.getState().setActiveLayer("layer-b");
    expect(active().activeLayerId).toBe("layer-b");
    store.getState().setActiveLayer(null);
    expect(active().activeLayerId).toBeNull();
  });

  it("steps the authored order then the inferred uncovered layer, clamping at both ends", () => {
    const { stepLayer: step } = store.getState();
    step(1);
    expect(active().activeLayerId).toBe("layer-a");
    step(1);
    expect(active().activeLayerId).toBe("layer-b");
    step(1);
    expect(active().activeLayerId).toBe("layer-c");
    step(1);
    expect(active().activeLayerId).toBe(UNCOVERED_LAYER_ID);
    step(1);
    expect(active().activeLayerId).toBe(UNCOVERED_LAYER_ID);
    step(-1);
    expect(active().activeLayerId).toBe("layer-c");
  });

  it("never mutates the persisted diff selection, file focus, or scroll", () => {
    const before = active();
    store.getState().setActiveLayer("layer-c");
    store.getState().stepLayer(-1);
    const after = active();
    expect(after.selection).toBe(before.selection);
    expect(after.selectedFilePath).toBe("notes.txt");
    expect(after.scrollTop).toBe(640);
    expect(after.commitSelection).toBe(before.commitSelection);
  });

  it("schedules no write-back: soloing is derived view state, never persisted", async () => {
    vi.useFakeTimers();
    const bridge = stubBridge({});
    store.getState().setActiveLayer("layer-a");
    store.getState().stepLayer(1);
    await vi.advanceTimersByTimeAsync(WRITE_BACK_DEBOUNCE_MS);
    expect(bridge.updateSession).not.toHaveBeenCalled();
  });

  it("does not carry the active layer into the persisted session", () => {
    const bridge = stubBridge({});
    store.getState().setActiveLayer("layer-b");
    store.getState().setScrollTop(720);
    store.getState().flushWriteBacks();
    expect(bridge.updateSession).toHaveBeenCalledTimes(1);
    const persisted = vi.mocked(bridge.updateSession).mock.calls[0]?.[0];
    expect(persisted).not.toHaveProperty("activeLayerId");
  });
});

describe("useReviewStore comment navigation", () => {
  const C_ADDED: Comment = {
    file: "added.txt",
    side: "additions",
    startLine: 1,
    endLine: 1,
    body: "first file",
    id: ID_A,
  };
  const C_GREET: Comment = {
    file: "greet.ts",
    side: "additions",
    startLine: 2,
    endLine: 2,
    body: "middle file",
    id: ID_B,
  };
  const C_NOTES: Comment = {
    file: "notes.txt",
    side: "additions",
    startLine: 6,
    endLine: 6,
    body: "last file",
    id: ID_C,
  };

  function seedComments(comments: Comment[], overrides: Partial<SessionSlice> = {}): void {
    const files = parsePatch(MULTI_STATUS_PATCH, "test");
    const base = createSessionSlice(
      { id: SESSION_ID, repo: { path: "/repo", name: "repo" } },
      {
        ...DERIVED,
        base: "main" as BranchName,
        head: "feature/x" as BranchName,
        selection: {
          kind: "branches",
          base: "main" as BranchName,
          head: "feature/x" as BranchName,
        },
        diff: { phase: "loaded", loadId: 1, files },
        comments,
      },
    );
    store.setState({
      boot: "ready",
      sessions: { [SESSION_ID]: { ...base, ...overrides } },
      activeSessionId: SESSION_ID,
      tabs: [{ kind: "session", id: SESSION_ID }],
    });
  }

  it("focuses a comment: sets the active id and moves file focus onto its file", () => {
    seedComments([C_ADDED, C_GREET, C_NOTES]);
    store.getState().focusComment(ID_B);
    expect(active().activeCommentId).toBe(ID_B);
    expect(active().selectedFilePath).toBe("greet.ts");
  });

  it("asks the surface to scroll, and only the surface's own report clears the request", () => {
    seedComments([C_ADDED, C_GREET, C_NOTES]);
    store.getState().focusComment(ID_B);
    expect(active().pendingScroll).toEqual({ kind: "comment", commentId: ID_B });

    store.getState().scrollServed({ kind: "comment", commentId: ID_A });
    expect(active().pendingScroll).toEqual({ kind: "comment", commentId: ID_B });

    store.getState().scrollServed({ kind: "comment", commentId: ID_B });
    expect(active().pendingScroll).toBeNull();
    expect(active().activeCommentId).toBe(ID_B);

    store.getState().focusComment(ID_B);
    expect(active().pendingScroll).toEqual({ kind: "comment", commentId: ID_B });
  });

  it("never leaves a scroll owed to a comment nothing is focused on", () => {
    seedComments([C_ADDED, C_GREET, C_NOTES]);
    const dismissals = [
      () => store.getState().clearActiveComment(),
      () => store.getState().selectFile("notes.txt"),
      () => store.getState().selectAdjacentFile(1),
      () => store.getState().discardComment(ID_B),
    ];
    for (const dismiss of dismissals) {
      store.getState().focusComment(ID_B);
      dismiss();
      expect(active().activeCommentId).toBeNull();
      expect(active().pendingScroll?.kind).not.toBe("comment");
    }
  });

  it("focuses a comment authored before a rename onto the file's current path", () => {
    const beforeRename: Comment = { ...C_ADDED, file: "oldname.txt" };
    seedComments([beforeRename], { collapsedFiles: new Set(["newname.txt"]) });
    store.getState().focusComment(ID_A);
    expect(active().activeCommentId).toBe(ID_A);
    expect(active().selectedFilePath).toBe("newname.txt");
    expect(active().collapsedFiles.has("newname.txt")).toBe(false);
  });

  it("follows a reference to a line: unfolds the file, asks for the line, focuses nothing", () => {
    seedComments([C_GREET], {
      collapsedFiles: new Set(["greet.ts"]),
      surface: "guide",
      activeCommentId: ID_B,
    });
    store.getState().focusReference("greet.ts", { side: "additions", startLine: 5, endLine: 6 });

    expect(active().selectedFilePath).toBe("greet.ts");
    expect(active().pendingScroll).toEqual({
      kind: "line",
      path: "greet.ts",
      line: 5,
      side: "additions",
    });
    expect(active().collapsedFiles.has("greet.ts")).toBe(false);
    expect(active().activeCommentId).toBeNull();
    expect(active().surface).toBe("diff");
  });

  it("falls back to the file when the line has drifted out of the diff", () => {
    seedComments([C_GREET]);
    store.getState().focusReference("greet.ts", { side: "additions", startLine: 50, endLine: 50 });

    expect(active().selectedFilePath).toBe("greet.ts");
    expect(active().pendingScroll).toEqual({ kind: "file", path: "greet.ts" });
  });

  it("reads a reference with no line as plain file navigation -- and that navigates", () => {
    seedComments([C_GREET], { surface: "guide" });
    store.getState().focusReference("greet.ts", null);

    expect(active().selectedFilePath).toBe("greet.ts");
    expect(active().pendingScroll).toEqual({ kind: "file", path: "greet.ts" });
    expect(active().surface).toBe("diff");
  });

  it("steps in document order from nothing, forward lands on the first comment", () => {
    seedComments([C_NOTES, C_ADDED, C_GREET]);
    const { stepComment } = store.getState();
    stepComment(1);
    expect(active().activeCommentId).toBe(ID_A);
    stepComment(1);
    expect(active().activeCommentId).toBe(ID_B);
    stepComment(1);
    expect(active().activeCommentId).toBe(ID_C);
  });

  it("wraps at both ends so the walk is a cycle", () => {
    seedComments([C_ADDED, C_GREET, C_NOTES]);
    const { stepComment } = store.getState();
    stepComment(-1);
    expect(active().activeCommentId).toBe(ID_C);
    stepComment(1);
    expect(active().activeCommentId).toBe(ID_A);
    stepComment(-1);
    expect(active().activeCommentId).toBe(ID_C);
  });

  it("steps only the visible (soloed) file set, skipping comments a layer hides", () => {
    const soloGreet: ReviewLayer[] = [
      {
        id: "only-greet",
        label: "Greeting",
        summary: "the greet file",
        ranges: [{ file: "greet.ts", side: "additions", startLine: 1, endLine: 1 }],
      },
    ];
    seedComments([C_ADDED, C_GREET, C_NOTES], { layers: soloGreet, activeLayerId: "only-greet" });
    const { stepComment } = store.getState();
    stepComment(1);
    expect(active().activeCommentId).toBe(ID_B);
    stepComment(1);
    expect(active().activeCommentId).toBe(ID_B);
  });

  it("clears the solo when focusing a comment the active layer would hide", () => {
    const soloGreet: ReviewLayer[] = [
      {
        id: "only-greet",
        label: "Greeting",
        summary: "the greet file",
        ranges: [{ file: "greet.ts", side: "additions", startLine: 1, endLine: 1 }],
      },
    ];
    seedComments([C_ADDED, C_GREET], { layers: soloGreet, activeLayerId: "only-greet" });
    store.getState().focusComment(ID_A);
    expect(active().activeLayerId).toBeNull();
    expect(active().activeCommentId).toBe(ID_A);
  });

  it("clears a dangling active id when the focused comment is discarded", () => {
    seedComments([C_ADDED, C_GREET]);
    store.getState().focusComment(ID_A);
    store.getState().discardComment(ID_A);
    expect(active().activeCommentId).toBeNull();
    store.getState().focusComment(ID_B);
    store.getState().discardComment("no-such-id");
    expect(active().activeCommentId).toBe(ID_B);
  });

  it("plain file navigation (tree click, j/k) dismisses the comment step-through", () => {
    seedComments([C_ADDED, C_GREET, C_NOTES]);
    store.getState().focusComment(ID_B);
    store.getState().selectFile("notes.txt");
    expect(active().activeCommentId).toBeNull();
    store.getState().focusComment(ID_B);
    store.getState().selectAdjacentFile(1);
    expect(active().activeCommentId).toBeNull();
  });

  it("asks for the file's own scroll however the reader picked it — click, j/k or ⇧R", () => {
    seedComments([C_GREET]);
    store.getState().selectFile("greet.ts");
    expect(active().pendingScroll).toEqual({ kind: "file", path: "greet.ts" });

    store.getState().selectAdjacentFile(1);
    const afterStep = active().selectedFilePath;
    expect(afterStep).not.toBe("greet.ts");
    expect(active().pendingScroll).toEqual({ kind: "file", path: afterStep });

    store.getState().markFileReadAndAdvance();
    const afterMark = active().selectedFilePath;
    expect(afterMark).not.toBe(afterStep);
    expect(active().pendingScroll).toEqual({ kind: "file", path: afterMark });
  });

  it("never persists the active comment id", () => {
    const bridge = stubBridge({});
    seedComments([C_ADDED]);
    store.getState().focusComment(ID_A);
    store.getState().flushWriteBacks();
    const persisted = vi.mocked(bridge.updateSession).mock.calls.at(-1)?.[0];
    expect(persisted).not.toHaveProperty("activeCommentId");
    expect(persisted).not.toHaveProperty("pendingScroll");
    expect(persisted?.selectedFilePath).toBe("added.txt");
  });
});
