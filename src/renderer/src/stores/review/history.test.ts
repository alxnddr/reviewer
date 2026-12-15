import { describe, expect, it, vi } from "vitest";
import type { Session } from "../../../../shared/session";
import { type Comment, type ReviewLayer, type ReviewOverview } from "../../../../shared/review";
import { MULTI_STATUS_PATCH } from "../../../../shared/diff/fixtures";
import { parsePatch } from "../../../../shared/diff/patch";
import { discardOf } from "../../../../shared/comment-discard";
import type { LivePosition } from "../../lib/history";
import { makeBridge, stubBridge, SESSION_ID } from "../__fixtures__/bridge";
import { createSessionSlice, selectCanTravel, type SessionSlice } from "../review";
import {
  DERIVED,
  store,
  active,
  storedSession,
  freshStorePerTest,
} from "../__fixtures__/review-store";

freshStorePerTest();

describe("useReviewStore page navigation", () => {
  const OVERVIEW: ReviewOverview = { title: "Add the greeting API", body: "What and why." };
  const LAYERS: ReviewLayer[] = [
    {
      id: "layer-a",
      label: "Greeting",
      summary: "New API",
      ranges: [{ file: "greet.ts", side: "additions", startLine: 2, endLine: 2 }],
    },
    {
      id: "layer-b",
      label: "Notes",
      summary: "Copy pass",
      ranges: [{ file: "notes.txt", side: "additions", startLine: 1, endLine: 1 }],
    },
  ];

  function seedTour(overrides: Partial<SessionSlice> = {}): void {
    const files = parsePatch(MULTI_STATUS_PATCH, "test");
    const seeded = createSessionSlice(
      { id: SESSION_ID, repo: { path: "/repo", name: "repo" } },
      {
        ...DERIVED,
        diff: { phase: "loaded", loadId: 1, files },
        selectedFilePath: "greet.ts",
        layers: LAYERS,
        overview: OVERVIEW,
        surface: "guide",
        ...overrides,
      },
    );
    store.setState({
      boot: "ready",
      sessions: { [SESSION_ID]: seeded },
      activeSessionId: SESSION_ID,
      tabs: [{ kind: "session", id: SESSION_ID }],
    });
  }

  it("a restored review with an overview opens on its Summary; one without opens on its diff", async () => {
    const withDoc = storedSession(SESSION_ID, "/repo", { layers: LAYERS, overview: OVERVIEW });
    stubBridge({
      listSessions: vi.fn().mockResolvedValue({ sessions: [withDoc], activeSessionId: SESSION_ID }),
    });
    store.setState({ boot: "pending" });
    await store.getState().hydrate();
    expect(active().surface).toBe("summary");

    const withoutDoc: Session = { ...withDoc, overview: null };
    const plainBridge = makeBridge({
      listSessions: vi
        .fn()
        .mockResolvedValue({ sessions: [withoutDoc], activeSessionId: SESSION_ID }),
    });
    vi.stubGlobal("window", { reviewer: plainBridge });
    store.setState({ boot: "pending" });
    await store.getState().hydrate();
    expect(active().surface).toBe("diff");
  });

  it("entering a chapter leaves the doc, and the doc clears the solo when re-entered", () => {
    seedTour();
    store.getState().setActiveLayer("layer-b");
    expect(active().surface).toBe("diff");
    expect(active().activeLayerId).toBe("layer-b");

    store.getState().openPage("guide");
    expect(active().surface).toBe("guide");
    expect(active().activeLayerId).toBeNull();
  });

  it("steps the doc as stop zero: forward enters chapter one, back off it returns", () => {
    seedTour();
    const { stepLayer: step } = store.getState();

    step(-1);
    expect(active().surface).toBe("guide");

    step(1);
    expect(active()).toMatchObject({ surface: "diff", activeLayerId: "layer-a" });
    step(1);
    expect(active().activeLayerId).toBe("layer-b");
    step(-1);
    expect(active().activeLayerId).toBe("layer-a");
    step(-1);
    expect(active()).toMatchObject({ surface: "guide", activeLayerId: null });
  });

  it("without a doc, stepping back off the first chapter still clamps", () => {
    seedTour({ overview: null, surface: "diff", activeLayerId: "layer-a" });
    store.getState().stepLayer(-1);
    expect(active()).toMatchObject({ surface: "diff", activeLayerId: "layer-a" });
  });

  const TOUR_COMMENT: Comment = {
    file: "greet.ts",
    side: "additions",
    startLine: 2,
    endLine: 2,
    body: "why",
    id: "33333333-3333-4333-8333-333333333333",
  };

  function docAt(top: number): void {
    store.getState().registerPlaceReader(SESSION_ID, () => ({ kind: "guide", top }));
  }

  function diffAt(path: string, offset: number): void {
    store
      .getState()
      .registerPlaceReader(SESSION_ID, () => ({ kind: "diff", anchor: { path, offset } }));
  }

  it("every jump records the place it leaves, as exactly one step", () => {
    const fromDiff = { surface: "diff", activeLayerId: "layer-a" } as const;
    const jumps: [string, Partial<SessionSlice>, () => void][] = [
      ["setActiveLayer", {}, () => store.getState().setActiveLayer("layer-b")],
      ["openPage", fromDiff, () => store.getState().openPage("guide")],
      ["closePage", {}, () => store.getState().closePage()],
      ["selectFile", fromDiff, () => store.getState().selectFile("greet.ts")],
      ["focusComment", fromDiff, () => store.getState().focusComment(TOUR_COMMENT.id)],
      [
        "focusReference",
        fromDiff,
        () =>
          store
            .getState()
            .focusReference("greet.ts", { side: "additions", startLine: 2, endLine: 2 }),
      ],
      [
        "focusReference, bare file",
        fromDiff,
        () => store.getState().focusReference("greet.ts", null),
      ],
      ["openLayerFile", {}, () => store.getState().openLayerFile("layer-b", "notes.txt")],
      ["openLayerComment", {}, () => store.getState().openLayerComment("layer-a", TOUR_COMMENT.id)],
    ];
    for (const [name, seed, jump] of jumps) {
      seedTour({ comments: [TOUR_COMMENT], ...seed });
      const before = store.getState().herePlace(active());
      jump();
      expect(active().history, name).toEqual({ back: [before], forward: [] });
    }
  });

  it("a walk inside one chapter is reading, not a step — j/k, n/p, ⇧R", () => {
    const walks: [string, () => void][] = [
      ["selectAdjacentFile", () => store.getState().selectAdjacentFile(1)],
      ["stepComment", () => store.getState().stepComment(1)],
      ["markFileReadAndAdvance", () => store.getState().markFileReadAndAdvance()],
    ];
    for (const [name, walk] of walks) {
      seedTour({ comments: [TOUR_COMMENT], surface: "diff", selectedFilePath: "added.txt" });
      const before = active();
      walk();
      expect(active(), name).not.toBe(before);
      expect(active().history, name).toBe(before.history);
    }
  });

  it("a walk that leaves the doc or changes the chapter is a step", () => {
    seedTour({ comments: [TOUR_COMMENT] });
    store.getState().selectAdjacentFile(1);
    expect(active().history.back).toEqual([{ kind: "guide", top: 0 }]);

    seedTour({ comments: [TOUR_COMMENT] });
    store.getState().stepComment(1);
    expect(active().history.back).toHaveLength(1);

    seedTour({ surface: "diff", activeLayerId: "layer-a" });
    store.getState().stepLayer(1);
    expect(active()).toMatchObject({ activeLayerId: "layer-b" });
    expect(active().history.back).toHaveLength(1);
  });

  it("reading is not navigation: scrolling, folding, marking and the comment walk's end", () => {
    seedTour({ surface: "diff", comments: [TOUR_COMMENT] });
    const before = active().history;
    store.getState().setScrollTop(5000);
    store.getState().setFileCollapsed("greet.ts", true);
    store.getState().toggleFileRead("greet.ts");
    store.getState().setDocTop("guide", 10);
    store.getState().clearActiveComment();
    expect(active().history).toBe(before);
  });

  it("back returns to the doc at the exact position it was left, over the chapter the exit soloed", () => {
    seedTour();
    docAt(2770);
    store.getState().setActiveLayer("layer-b");
    store.getState().goBack();
    expect(active()).toMatchObject({
      surface: "guide",
      activeLayerId: null,
      docReturn: { page: "guide", to: { kind: "position", top: 2770 } },
    });
    expect(active().history.back).toEqual([]);
    expect(active().history.forward).toHaveLength(1);
  });

  it("the place left is read off the surface at that moment, not the debounced report", () => {
    seedTour();
    store.getState().setDocTop("guide", 100);
    docAt(2770);
    store.getState().focusReference("notes.txt", null);
    expect(active().history.back).toEqual([{ kind: "guide", top: 2770 }]);
  });

  it("forward and back restore the diff as it was left: chapter, file, focus and anchor", () => {
    seedTour({
      comments: [TOUR_COMMENT],
      surface: "diff",
      activeLayerId: "layer-a",
      selectedFilePath: "greet.ts",
      activeCommentId: TOUR_COMMENT.id,
    });
    diffAt("greet.ts", 640);
    store.getState().openPage("guide");
    docAt(1200);
    store.getState().goBack();
    expect(active()).toMatchObject({
      surface: "diff",
      activeLayerId: "layer-a",
      selectedFilePath: "greet.ts",
      activeCommentId: TOUR_COMMENT.id,
      pendingScroll: { kind: "anchor", path: "greet.ts", offset: 640 },
    });

    diffAt("greet.ts", 700);
    store.getState().goForward();
    expect(active()).toMatchObject({
      surface: "guide",
      docReturn: { page: "guide", to: { kind: "position", top: 1200 } },
    });
    store.getState().goBack();
    expect(active().pendingScroll).toEqual({ kind: "anchor", path: "greet.ts", offset: 700 });
  });

  it("a diff left before it had laid out comes back to its focused file", () => {
    seedTour({ surface: "diff", selectedFilePath: "notes.txt" });
    store.getState().openPage("guide");
    store.getState().goBack();
    expect(active().pendingScroll).toEqual({ kind: "file", path: "notes.txt" });
  });

  it("going back and forward records no step; a new move after going back drops forward", () => {
    seedTour();
    store.getState().setActiveLayer("layer-a");
    store.getState().setActiveLayer("layer-b");
    expect(active().history.back).toHaveLength(2);

    store.getState().goBack();
    store.getState().goBack();
    expect(active()).toMatchObject({ surface: "guide" });
    expect(active().history).toMatchObject({ back: [], forward: [{}, {}] });
    store.getState().goForward();
    expect(active()).toMatchObject({ activeLayerId: "layer-a" });
    expect(active().history.back).toHaveLength(1);
    expect(active().history.forward).toHaveLength(1);

    store.getState().focusReference("notes.txt", null);
    expect(active().history.forward).toEqual([]);
    expect(active().history.back).toHaveLength(2);
  });

  it("back and forward with nowhere to go write nothing", () => {
    seedTour();
    const before = active();
    store.getState().goBack();
    store.getState().goForward();
    expect(active()).toBe(before);
  });

  it("a start tab has no history, even with a review tab behind it", () => {
    seedTour();
    store.getState().setActiveLayer("layer-b");
    store.setState({ activeStartTabId: "start-1" });
    const before = active();
    store.getState().goBack();
    expect(active()).toBe(before);
    expect(selectCanTravel(store.getState(), "back")).toBe(false);

    store.setState({ activeStartTabId: null });
    expect(selectCanTravel(store.getState(), "back")).toBe(true);
  });

  it("a reader answers only while it is registered, and only for its own surface", () => {
    seedTour();
    const unregister = store
      .getState()
      .registerPlaceReader(SESSION_ID, () => ({ kind: "guide", top: 900 }));
    expect(store.getState().herePlace(active())).toEqual({ kind: "guide", top: 900 });
    unregister();
    store.getState().setDocTop("guide", 40);
    expect(store.getState().herePlace(active())).toEqual({ kind: "guide", top: 40 });
  });

  it("o, o comes back where it left: with nothing soloed the doc opens at its position", () => {
    seedTour();
    store.getState().setDocTop("guide", 3000);
    store.getState().closePage();
    expect(active().surface).toBe("diff");

    store.getState().openPage("guide");
    expect(active()).toMatchObject({
      surface: "guide",
      docReturn: { page: "guide", to: { kind: "position", top: 3000 } },
    });
  });

  it("the doc's file row is one step: it solos, selects, and Back is the doc", () => {
    seedTour();
    store.getState().openLayerFile("layer-b", "notes.txt");
    expect(active()).toMatchObject({
      surface: "diff",
      activeLayerId: "layer-b",
      selectedFilePath: "notes.txt",
      pendingScroll: { kind: "file", path: "notes.txt" },
    });
    expect(active().history.back).toHaveLength(1);
    store.getState().goBack();
    expect(active().surface).toBe("guide");
  });

  it("the doc's comment door is one step too, and still clears a solo that hides the finding", () => {
    seedTour({ comments: [TOUR_COMMENT] });
    store.getState().openLayerComment("layer-a", TOUR_COMMENT.id);
    expect(active()).toMatchObject({
      surface: "diff",
      activeLayerId: "layer-a",
      activeCommentId: TOUR_COMMENT.id,
      selectedFilePath: "greet.ts",
    });
    expect(active().history.back).toHaveLength(1);

    seedTour({ comments: [TOUR_COMMENT] });
    store.getState().openLayerComment("layer-b", TOUR_COMMENT.id);
    expect(active()).toMatchObject({ activeLayerId: null });

    seedTour({ comments: [TOUR_COMMENT] });
    store.getState().openLayerComment("layer-b", "no-such-comment");
    expect(active()).toMatchObject({ activeLayerId: "layer-b", surface: "diff" });
  });

  it("going *to* the doc from a chapter opens on that chapter — the hub landing", () => {
    seedTour();
    store.getState().setDocTop("guide", 2733);
    store.getState().openLayerFile("layer-a", "greet.ts");
    store.getState().setActiveLayer("layer-b");
    store.getState().openPage("guide");
    expect(active()).toMatchObject({
      activeLayerId: null,
      docReturn: { page: "guide", to: { kind: "chapter", layerId: "layer-b" } },
    });
  });

  it("a chapter left two moves ago cannot win: the landing is planned from what is soloed now", () => {
    seedTour();
    store.getState().setActiveLayer("layer-b");
    store.getState().openPage("guide");
    store.getState().setDocTop("guide", 0);
    store.getState().focusReference("notes.txt", null);
    store.getState().openPage("guide");
    expect(active().docReturn).toEqual({ page: "guide", to: { kind: "position", top: 0 } });
  });

  it("moved on with nothing soloed: the position, never the top", () => {
    seedTour();
    store.getState().setDocTop("guide", 3000);
    store.getState().closePage();
    store.getState().selectAdjacentFile(1);
    store.getState().openPage("guide");
    expect(active().docReturn).toEqual({ page: "guide", to: { kind: "position", top: 3000 } });
  });

  it("stepping back off the first chapter plans a landing like any other way in", () => {
    seedTour({ surface: "diff", activeLayerId: "layer-a", docTops: { summary: 0, guide: 900 } });
    store.getState().stepLayer(-1);
    expect(active()).toMatchObject({
      surface: "guide",
      activeLayerId: null,
      docReturn: { page: "guide", to: { kind: "chapter", layerId: "layer-a" } },
    });
  });

  it("the doc's own position report spends the request, so a bare remount restores it", () => {
    seedTour({ surface: "diff", activeLayerId: "layer-b" });
    store.getState().openPage("guide");
    expect(active().docReturn).toEqual({
      page: "guide",
      to: { kind: "chapter", layerId: "layer-b" },
    });
    store.getState().setDocTop("guide", 4008);
    expect(active()).toMatchObject({ docReturn: null, docTops: { summary: 0, guide: 4008 } });
  });

  it("opening a doc that is already up plans nothing and records nothing", () => {
    seedTour({ docTops: { summary: 0, guide: 1200 } });
    const before = active();
    store.getState().openPage("guide");
    expect(active()).toBe(before);
  });

  it("any navigation that targets the diff leaves the doc", () => {
    seedTour();
    store.getState().selectFile("notes.txt");
    expect(active().surface).toBe("diff");

    const comment: Comment = {
      file: "greet.ts",
      side: "additions",
      startLine: 2,
      endLine: 2,
      body: "why",
      id: "22222222-2222-4222-8222-222222222222",
    };
    seedTour({ comments: [comment] });
    store.getState().focusComment(comment.id);
    expect(active().surface).toBe("diff");
  });

  function summaryAt(top: number): void {
    store.getState().registerPlaceReader(SESSION_ID, () => ({ kind: "summary", top }));
  }

  it("a finding opened in the diff from the Summary: Back is the Summary where it was left", () => {
    seedTour({ comments: [TOUR_COMMENT], surface: "summary" });
    store.getState().toggleFinding(TOUR_COMMENT.id);
    summaryAt(820);
    store.getState().openLayerComment("layer-a", TOUR_COMMENT.id);
    expect(active()).toMatchObject({
      surface: "diff",
      activeLayerId: "layer-a",
      activeCommentId: TOUR_COMMENT.id,
    });
    expect(active().history.back).toEqual([
      { kind: "summary", top: 820, commentId: null, openFindings: new Set([TOUR_COMMENT.id]) },
    ]);

    store.getState().goBack();
    expect(active()).toMatchObject({
      surface: "summary",
      activeLayerId: null,
      docReturn: { page: "summary", to: { kind: "position", top: 820 } },
    });
    expect(active().openFindings.has(TOUR_COMMENT.id)).toBe(true);
  });

  it("a finding in no chapter opens by focusComment, and Back is the Summary too", () => {
    seedTour({ comments: [TOUR_COMMENT], surface: "summary" });
    summaryAt(300);
    store.getState().focusComment(TOUR_COMMENT.id);
    expect(active()).toMatchObject({ surface: "diff", activeLayerId: null });
    store.getState().goBack();
    expect(active()).toMatchObject({
      surface: "summary",
      docReturn: { page: "summary", to: { kind: "position", top: 300 } },
    });
  });

  it("opening a finding is reading, not navigation, and a second press shuts it", () => {
    seedTour({ comments: [TOUR_COMMENT], surface: "summary" });
    const before = active().history;
    store.getState().toggleFinding(TOUR_COMMENT.id);
    expect(active().openFindings.has(TOUR_COMMENT.id)).toBe(true);
    store.getState().toggleFinding(TOUR_COMMENT.id);
    expect(active().openFindings.has(TOUR_COMMENT.id)).toBe(false);
    expect(active().history).toBe(before);
  });

  it("the two pages are two places: each keeps its own position, and moving between them is a step", () => {
    seedTour({ surface: "summary" });
    store.getState().setDocTop("summary", 640);
    summaryAt(640);
    store.getState().openPage("guide");
    expect(active()).toMatchObject({
      surface: "guide",
      docReturn: { page: "guide", to: { kind: "position", top: 0 } },
    });
    expect(active().history.back).toEqual([
      { kind: "summary", top: 640, commentId: null, openFindings: new Set() },
    ]);

    store.getState().setDocTop("guide", 2000);
    docAt(2000);
    store.getState().openPage("summary");
    expect(active()).toMatchObject({
      surface: "summary",
      docTops: { summary: 640, guide: 2000 },
      docReturn: { page: "summary", to: { kind: "position", top: 640 } },
    });
    expect(active().history.back).toEqual([
      { kind: "summary", top: 640, commentId: null, openFindings: new Set() },
      { kind: "guide", top: 2000 },
    ]);
  });

  function walkComments(): [Comment, Comment, Comment] {
    const at = (id: number, line: number, severity?: Comment["severity"]): Comment => ({
      file: "greet.ts",
      side: "additions",
      startLine: line,
      endLine: line,
      body: `finding ${id}`,
      id: `44444444-4444-4444-8444-00000000000${id}`,
      ...(severity === undefined ? {} : { severity }),
    });
    return [at(1, 1, "minor"), at(2, 2), at(3, 4, "blocking")];
  }

  it("N and P walk the page's own order and stop at both ends", () => {
    const [minor, unranked, blocking] = walkComments();
    seedTour({ comments: walkComments(), surface: "summary" });
    const before = active().history;
    const focused = (): string | null => active().activeCommentId;

    store.getState().stepFinding(1);
    expect(focused()).toBe(blocking.id);
    store.getState().stepFinding(1);
    expect(focused()).toBe(minor.id);
    store.getState().stepFinding(1);
    expect(focused()).toBe(unranked.id);
    store.getState().stepFinding(1);
    expect(focused()).toBe(unranked.id);
    store.getState().stepFinding(-1);
    expect(focused()).toBe(minor.id);

    expect(active()).toMatchObject({ surface: "summary", pendingScroll: null });
    expect(active().history).toBe(before);
  });

  it("P from no focus starts on the last row, and the walk is the Summary's alone", () => {
    const [, unranked] = walkComments();
    seedTour({ comments: walkComments(), surface: "summary" });
    store.getState().stepFinding(-1);
    expect(active().activeCommentId).toBe(unranked.id);

    seedTour({ comments: walkComments(), surface: "guide" });
    store.getState().stepFinding(1);
    store.getState().focusFinding(unranked.id);
    expect(active().activeCommentId).toBeNull();
  });

  it("triage: discarding the focused row moves the focus, and the openness, to the next kept one", () => {
    const [minor, unranked, blocking] = walkComments();
    seedTour({ comments: walkComments(), surface: "summary" });
    const discard = (id: string | undefined): unknown => {
      const comment = active().comments.find((candidate) => candidate.id === id);
      return comment === undefined ? null : discardOf(active().discards, comment);
    };
    store.getState().focusFinding(blocking.id);
    store.getState().toggleFinding(blocking.id);

    store.getState().discardFinding(blocking.id, null);
    expect(discard(blocking.id)).toEqual({ note: null });
    expect(active().activeCommentId).toBe(minor.id);
    expect(active().openFindings).toEqual(new Set([minor.id]));

    store.getState().discardFinding(unranked.id, "noise");
    expect(active().activeCommentId).toBe(minor.id);

    store.getState().discardFinding(minor.id, null);
    expect(active().activeCommentId).toBeNull();

    store.getState().focusFinding(blocking.id);
    store.getState().discardFinding(blocking.id, "Not worth it.");
    expect(discard(blocking.id)).toEqual({ note: "Not worth it." });
    expect(active().activeCommentId).toBe(blocking.id);

    store.getState().setCommentDiscard(blocking.id, null);
    expect(discard(blocking.id)).toBeNull();
    expect(active().activeCommentId).toBe(blocking.id);
    expect(active().surface).toBe("summary");
  });

  it("a row focused by hand is where N goes on from, and Esc clears it", () => {
    const [minor, unranked] = walkComments();
    seedTour({ comments: walkComments(), surface: "summary" });
    store.getState().focusFinding(minor.id);
    store.getState().stepFinding(1);
    expect(active().activeCommentId).toBe(unranked.id);
    store.getState().clearActiveComment();
    expect(active().activeCommentId).toBeNull();
  });

  it("Open in diff from a focused row, then Back: the same pixel, the same rows open, the same focus", () => {
    const [minor, unranked, blocking] = walkComments();
    seedTour({ comments: walkComments(), surface: "summary" });
    store.getState().toggleFinding(blocking.id);
    store.getState().toggleFinding(unranked.id);
    store.getState().focusFinding(minor.id);
    summaryAt(1310);
    store.getState().openLayerComment("layer-a", unranked.id);
    expect(active()).toMatchObject({ surface: "diff", activeCommentId: unranked.id });

    store.getState().goBack();
    expect(active()).toMatchObject({
      surface: "summary",
      activeCommentId: minor.id,
      pendingScroll: null,
      docReturn: { page: "summary", to: { kind: "position", top: 1310 } },
    });
    expect([...active().openFindings].toSorted()).toEqual([blocking.id, unranked.id].toSorted());
  });

  it("Back two hops to a Summary entry returns the rows open when it was recorded", () => {
    const [minor, unranked, blocking] = walkComments();
    seedTour({ comments: walkComments(), surface: "summary" });
    let live: LivePosition = { kind: "summary", top: 2000 };
    store.getState().registerPlaceReader(SESSION_ID, () => live);
    store.getState().toggleFinding(blocking.id);
    store.getState().toggleFinding(minor.id);
    store.getState().openPage("guide");
    live = { kind: "guide", top: 0 };
    store.getState().openPage("summary");
    live = { kind: "summary", top: 0 };
    store.getState().toggleFinding(blocking.id);
    store.getState().toggleFinding(minor.id);
    store.getState().toggleFinding(unranked.id);

    store.getState().goBack();
    store.getState().goBack();
    expect(active()).toMatchObject({
      surface: "summary",
      docReturn: { page: "summary", to: { kind: "position", top: 2000 } },
    });
    expect([...active().openFindings].toSorted()).toEqual([blocking.id, minor.id].toSorted());

    live = { kind: "summary", top: 2000 };
    store.getState().goForward();
    live = { kind: "guide", top: 0 };
    store.getState().goForward();
    expect(active()).toMatchObject({
      surface: "summary",
      docReturn: { page: "summary", to: { kind: "position", top: 0 } },
    });
    expect([...active().openFindings]).toEqual([unranked.id]);
  });

  it("a row whose finding was deleted since is dropped on the way back", () => {
    const [minor, unranked] = walkComments();
    seedTour({ comments: walkComments(), surface: "summary" });
    store.getState().toggleFinding(minor.id);
    store.getState().toggleFinding(unranked.id);
    summaryAt(900);
    store.getState().closePage();
    store.setState({
      sessions: {
        [SESSION_ID]: {
          ...active(),
          comments: active().comments.filter((c) => c.id !== minor.id),
        },
      },
    });
    store.getState().goBack();
    expect(active().surface).toBe("summary");
    expect([...active().openFindings]).toEqual([unranked.id]);
  });

  it("rows restored as they are held keep the set the slice already holds", () => {
    const [minor] = walkComments();
    seedTour({ comments: walkComments(), surface: "summary" });
    store.getState().toggleFinding(minor.id);
    const held = active().openFindings;
    summaryAt(900);
    store.getState().closePage();
    store.getState().goBack();
    expect(active().openFindings).toBe(held);
  });

  it("the Summary opens where it was left even with a chapter soloed; the Guide on the chapter", () => {
    seedTour({ surface: "diff", activeLayerId: "layer-b", docTops: { summary: 500, guide: 900 } });
    store.getState().openPage("summary");
    expect(active().docReturn).toEqual({ page: "summary", to: { kind: "position", top: 500 } });
    seedTour({ surface: "diff", activeLayerId: "layer-b", docTops: { summary: 500, guide: 900 } });
    store.getState().openPage("guide");
    expect(active().docReturn).toEqual({
      page: "guide",
      to: { kind: "chapter", layerId: "layer-b" },
    });
  });

  it("a page's report spends only its own request", () => {
    seedTour({ surface: "diff", activeLayerId: "layer-b" });
    store.getState().openPage("guide");
    store.getState().setDocTop("summary", 100);
    expect(active().docReturn).toEqual({
      page: "guide",
      to: { kind: "chapter", layerId: "layer-b" },
    });
    store.getState().setDocTop("guide", 40);
    expect(active().docReturn).toBeNull();
  });

  it("closing either page goes to the full diff; from the Summary, forward enters chapter one", () => {
    seedTour({ surface: "summary", activeLayerId: null });
    store.getState().closePage();
    expect(active()).toMatchObject({ surface: "diff", activeLayerId: null });
    store.getState().closePage();
    expect(active().history.back).toHaveLength(1);

    seedTour({ surface: "summary" });
    store.getState().stepLayer(1);
    expect(active()).toMatchObject({ surface: "diff", activeLayerId: "layer-a" });
  });

  it("a review with no overview has no page to open", () => {
    seedTour({ overview: null, surface: "diff" });
    const before = active();
    store.getState().openPage("summary");
    store.getState().openPage("guide");
    expect(active()).toBe(before);
  });

  it("is derived view state: neither the doc, its position nor the history reaches disk", () => {
    seedTour();
    const bridge = stubBridge({});
    store.getState().setActiveLayer("layer-a");
    store.getState().setScrollTop(120);
    store.getState().flushWriteBacks();
    const persisted = vi.mocked(bridge.updateSession).mock.calls[0]?.[0];
    expect(persisted).not.toHaveProperty("surface");
    expect(persisted).not.toHaveProperty("docTops");
    expect(persisted).not.toHaveProperty("openFindings");
    expect(persisted).not.toHaveProperty("history");
    expect(persisted).not.toHaveProperty("docReturn");
    expect(persisted?.overview).toEqual(OVERVIEW);
  });
});
