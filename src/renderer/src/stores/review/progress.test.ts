import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewerBridge } from "../../../../shared/ipc";
import { type Comment, type ReviewLayer } from "../../../../shared/review";
import { MULTI_STATUS_PATCH } from "../../../../shared/diff/fixtures";
import { parsePatch } from "../../../../shared/diff/patch";
import { tallyRead } from "../../lib/read-progress";
import { makeBridge, stubBridge, SESSION_ID, SHA_A } from "../__fixtures__/bridge";
import { createSessionSlice } from "../review";
import {
  ID_A,
  DERIVED,
  store,
  active,
  slice,
  patchActive,
  openFixtureRepo,
  storedSession,
  refsReviewSession,
  hydrateWith,
  freshStorePerTest,
} from "../__fixtures__/review-store";

freshStorePerTest();

describe("the initial fold seed", () => {
  const LOCK_PATCH = [
    "diff --git a/bun.lock b/bun.lock",
    "index 5555555..6666666 100644",
    "--- a/bun.lock",
    "+++ b/bun.lock",
    "@@ -1,1 +1,2 @@",
    " lockfileVersion: 1",
    "+  added-dep@1.0.0:",
    "",
  ].join("\n");
  const WITH_LOCK = `${MULTI_STATUS_PATCH}${LOCK_PATCH}`;

  function bridgeWithLock(): ReviewerBridge {
    return makeBridge({
      getDiff: vi.fn().mockResolvedValue({ ok: true, value: { patch: WITH_LOCK } }),
    });
  }

  it("folds the machine-written files of a plain repo session, and only those", async () => {
    await openFixtureRepo(bridgeWithLock());
    await vi.waitFor(() => {
      expect(active().diff.phase).toBe("loaded");
    });

    expect([...active().collapsedFiles]).toEqual(["bun.lock"]);
    expect(active().foldsSeeded).toBe(true);
  });

  it("leaves the diff alone in every other respect — folding is presentation", async () => {
    await openFixtureRepo(bridgeWithLock());
    await vi.waitFor(() => {
      expect(active().diff.phase).toBe("loaded");
    });
    const loaded = active().diff;
    const files = loaded.phase === "loaded" ? loaded.files : [];

    expect(files.map((file) => file.path)).toContain("bun.lock");
    expect(active().readFiles.size).toBe(0);
    expect(tallyRead(files, active().readFiles).total).toBe(files.length);
  });

  it("seeds once: a file the reader opened back up does not re-fold on the next load", async () => {
    const bridge = bridgeWithLock();
    await openFixtureRepo(bridge);
    await vi.waitFor(() => {
      expect(active().diff.phase).toBe("loaded");
    });
    store.getState().setFileCollapsed("bun.lock", false);
    expect(active().collapsedFiles.size).toBe(0);

    store.getState().setBase("main");
    await vi.waitFor(() => {
      expect(active().diff.phase).toBe("loaded");
    });
    expect(active().collapsedFiles.size).toBe(0);
  });

  it("does not re-seed a session restored with the flag already set", async () => {
    const bridge = bridgeWithLock();
    await hydrateWith(bridge, {
      sessions: [storedSession(ID_A, "/repo-a", { foldsSeeded: true })],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });
    expect(slice(ID_A).collapsedFiles.size).toBe(0);
  });

  it("folds a review's skim layer as well as the heuristic's own finds", async () => {
    const bridge = bridgeWithLock();
    await hydrateWith(bridge, {
      sessions: [
        {
          ...refsReviewSession(ID_A, "/repo-a", "main", SHA_A),
          layers: [
            {
              id: "mech",
              label: "Mechanical",
              skim: true,
              ranges: [{ file: "notes.txt", side: "additions", startLine: 6, endLine: 6 }],
            },
          ],
        },
      ],
      activeSessionId: ID_A,
    });
    await vi.waitFor(() => {
      expect(slice(ID_A).diff.phase).toBe("loaded");
    });

    expect([...slice(ID_A).collapsedFiles].toSorted()).toEqual(["bun.lock", "notes.txt"]);
  });
});

describe("reading progress", () => {
  const layers: ReviewLayer[] = [
    {
      id: "greeting",
      label: "Greeting",
      summary: "s",
      ranges: [
        { file: "greet.ts", side: "additions", startLine: 4, endLine: 6 },
        { file: "added.txt", side: "additions", startLine: 1, endLine: 1 },
      ],
    },
    {
      id: "notes",
      label: "Notes",
      summary: "s",
      ranges: [{ file: "notes.txt", side: "additions", startLine: 6, endLine: 6 }],
    },
  ];

  beforeEach(() => {
    const files = parsePatch(MULTI_STATUS_PATCH, "read-test");
    const seeded = createSessionSlice(
      { id: SESSION_ID, repo: { path: "/repo", name: "repo" } },
      {
        ...DERIVED,
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: "greet.ts",
        layers,
      },
    );
    store.setState({
      boot: "ready",
      sessions: { [SESSION_ID]: seeded },
      activeSessionId: SESSION_ID,
      tabs: [{ kind: "session", id: SESSION_ID }],
    });
  });

  it("marking a file read folds it away, and unmarking opens it back up", () => {
    store.getState().setFileRead("greet.ts", true);
    expect([...active().readFiles.keys()]).toEqual(["greet.ts"]);
    expect(active().collapsedFiles.has("greet.ts")).toBe(true);

    store.getState().setFileRead("greet.ts", false);
    expect(active().readFiles.size).toBe(0);
    expect(active().collapsedFiles.has("greet.ts")).toBe(false);
  });

  it("folding a file by hand leaves the read mark alone, either way round", () => {
    store.getState().setFileCollapsed("greet.ts", true);
    expect(active().readFiles.size).toBe(0);

    store.getState().setFileRead("greet.ts", true);
    store.getState().setFileCollapsed("greet.ts", false);
    expect(active().collapsedFiles.has("greet.ts")).toBe(false);
    expect([...active().readFiles.keys()]).toEqual(["greet.ts"]);
  });

  it("`r` flips the focused file when no path is named", () => {
    store.getState().toggleFileRead();
    expect([...active().readFiles.keys()]).toEqual(["greet.ts"]);
    store.getState().toggleFileRead();
    expect(active().readFiles.size).toBe(0);
  });

  it("`⇧R` marks the focused file and lands on the next one still unread", () => {
    store.getState().setFileRead("img.png", true);
    store.getState().markFileReadAndAdvance();

    expect([...active().readFiles.keys()].toSorted()).toEqual(["greet.ts", "img.png"]);
    expect(active().selectedFilePath).toBe("newname.txt");
  });

  it("marks and stays put with nothing unread ahead, rather than wrapping to the top", () => {
    store.getState().selectFile("notes.txt");
    store.getState().markFileReadAndAdvance();

    expect(active().selectedFilePath).toBe("notes.txt");
    expect([...active().readFiles.keys()]).toEqual(["notes.txt"]);
  });

  it("advances in the soloed order, so the selection never leaves the surface", () => {
    store.getState().selectFile("added.txt");
    store.getState().setActiveLayer("greeting");
    store.getState().markFileReadAndAdvance();

    expect(active().selectedFilePath).toBe("greet.ts");
  });

  it("moving is moving: it dismisses the comment walk and leaves the page", () => {
    patchActive({
      surface: "guide",
      activeCommentId: ID_A,
      pendingScroll: { kind: "comment", commentId: ID_A },
    });
    store.getState().markFileReadAndAdvance();

    expect(active().selectedFilePath).toBe("img.png");
    expect(active().surface).toBe("diff");
    expect(active().activeCommentId).toBeNull();
  });

  it("costs no write-back once there is nothing left to mark and nowhere left to go", () => {
    const bridge = stubBridge({});
    store.getState().selectFile("notes.txt");
    store.getState().setFileRead("notes.txt", true);
    store.getState().flushWriteBacks();
    vi.mocked(bridge.updateSession).mockClear();

    store.getState().markFileReadAndAdvance();
    store.getState().flushWriteBacks();
    expect(bridge.updateSession).not.toHaveBeenCalled();
  });

  it("marks a whole layer's extent, and only the files the diff carries", () => {
    store.getState().setLayerRead("greeting", true);
    expect([...active().readFiles.keys()].toSorted()).toEqual(["added.txt", "greet.ts"]);
    expect(active().collapsedFiles.has("notes.txt")).toBe(false);
  });

  it("clearing is scoped to the paths it was given", () => {
    store.getState().setLayerRead("greeting", true);
    store.getState().setLayerRead("notes", true);
    store.getState().clearFilesRead(["greet.ts"]);
    expect([...active().readFiles.keys()].toSorted()).toEqual(["added.txt", "notes.txt"]);
  });

  it("persists: a reader who quits mid-review comes back to the review mid-read", () => {
    const bridge = stubBridge({});
    store.getState().setFileRead("greet.ts", true);
    store.getState().setLayerRead("greeting", true);
    store.getState().flushWriteBacks();

    expect(bridge.updateSession).toHaveBeenCalledTimes(1);
    const persisted = vi.mocked(bridge.updateSession).mock.calls[0]?.[0];
    expect(Object.keys(persisted?.readFiles ?? {})).toContain("greet.ts");
    expect(persisted?.collapsedFiles).toContain("greet.ts");
  });

  it("a gesture that changes nothing costs no write-back, and so no disk write", () => {
    const bridge = stubBridge({});
    store.getState().setFileRead("greet.ts", true);
    store.getState().flushWriteBacks();
    vi.mocked(bridge.updateSession).mockClear();

    store.getState().setFileRead("greet.ts", true);
    store.getState().flushWriteBacks();
    expect(bridge.updateSession).not.toHaveBeenCalled();
  });

  it("a path the loaded diff does not carry is a no-op, never a mark for nothing", () => {
    const before = active().readFiles;
    store.getState().setFileRead("nope.ts", true);
    expect(active().readFiles).toBe(before);
  });

  it("focusing a comment opens the file it lives in, so its card is on the surface", () => {
    const comment: Comment = {
      id: ID_A,
      file: "greet.ts",
      side: "additions",
      startLine: 4,
      endLine: 4,
      body: "b",
    };
    patchActive({ comments: [comment] });
    store.getState().setFileRead("greet.ts", true);
    expect(active().collapsedFiles.has("greet.ts")).toBe(true);

    store.getState().focusComment(ID_A);
    expect(active().collapsedFiles.has("greet.ts")).toBe(false);
    expect(active().readFiles.has("greet.ts")).toBe(true);
  });
});
