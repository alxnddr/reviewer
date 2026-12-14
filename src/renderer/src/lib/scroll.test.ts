import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  anchorAt,
  createScrollCapture,
  docMountReturn,
  docPosition,
  planDocReturn,
  planScrollRestore,
  NO_DOC_TOPS,
  type DocReturn,
  type DocTops,
  type PageReturn,
  samePendingScroll,
  SCROLL_CAPTURE_DEBOUNCE_MS,
  type PendingScroll,
  type ScrollRestore,
} from "./scroll";

describe("planScrollRestore", () => {
  it("serves an outstanding comment jump over everything below it", () => {
    // The mount that IS the click: opening a finding from the tour doc mounts the diff
    // pane, and the reader asked for that comment, not for wherever they last were.
    const plan = planScrollRestore(1200, "src/app.ts", { kind: "comment", commentId: "c7" });
    expect(plan).toEqual<ScrollRestore>({ kind: "comment", commentId: "c7" });
  });

  it("serves an outstanding line jump the same way — a reference's chip is that click too", () => {
    const line: PendingScroll = { kind: "line", path: "src/app.ts", line: 40, side: "additions" };
    expect(planScrollRestore(1200, "src/other.ts", line)).toEqual<ScrollRestore>(line);
  });

  it("serves an outstanding file jump over the recorded position — the row the reader clicked", () => {
    // The ranking this file exists to get right. A chapter's file row and a bare-path
    // reference both leave the doc, which mounts the diff pane, so the recorded position is
    // live on the very commit the reader asked to be taken somewhere else. It is the file
    // focus the *session* carried in that the position outranks, not the one just picked.
    const file: PendingScroll = { kind: "file", path: "src/app.ts" };
    expect(planScrollRestore(1200, "src/app.ts", file)).toEqual<ScrollRestore>(file);
  });

  it("restores a recorded position, and it wins over a focused file (one owner)", () => {
    const plan = planScrollRestore(1200, "src/app.ts", null);
    // Exactly one owner: position, never also the file jump.
    expect(plan).toEqual<ScrollRestore>({ kind: "position", position: 1200 });
  });

  it("jumps to the focused file when no position is recorded", () => {
    const plan = planScrollRestore(0, "src/app.ts", null);
    expect(plan).toEqual<ScrollRestore>({ kind: "item", filePath: "src/app.ts" });
  });

  it("issues nothing — starts at the top — with neither a position nor a file", () => {
    expect(planScrollRestore(0, null, null)).toEqual<ScrollRestore>({ kind: "none" });
  });

  it("never emits a position restore for a zero scrollTop (absence, not pixel 0)", () => {
    expect(planScrollRestore(0, null, null).kind).not.toBe("position");
    expect(planScrollRestore(0, "src/app.ts", null).kind).not.toBe("position");
  });
});

describe("planDocReturn", () => {
  // The hub landing — `O`, `⇧O`, the rail's rows, stepping back off chapter one. Going *back* to a
  // page never asks it (that is `docPosition`, off the history entry).
  const TOPS: DocTops = { summary: 640, guide: 3000 };

  it("opens the Guide on the chapter the reader is in", () => {
    expect(planDocReturn("guide", TOPS, "layer-9")).toEqual<PageReturn>({
      page: "guide",
      to: { kind: "chapter", layerId: "layer-9" },
    });
  });

  it("with nothing soloed, falls back to the Guide's position, never the top", () => {
    expect(planDocReturn("guide", TOPS, null)).toEqual<PageReturn>({
      page: "guide",
      to: { kind: "position", top: 3000 },
    });
  });

  it("the Summary has no chapters: it opens where the reader last was on it, soloed or not", () => {
    expect(planDocReturn("summary", TOPS, "layer-9")).toEqual<PageReturn>({
      page: "summary",
      to: { kind: "position", top: 640 },
    });
  });

  it("a position of 0 is a position like any other, which the page is drawn at", () => {
    expect(planDocReturn("summary", NO_DOC_TOPS, null)).toEqual<PageReturn>({
      page: "summary",
      to: { kind: "position", top: 0 },
    });
  });
});

describe("docPosition", () => {
  it("is the exact position a history entry recorded, whatever is soloed", () => {
    expect(docPosition(2770)).toEqual<DocReturn>({ kind: "position", top: 2770 });
  });

  it("is the top as a position, not as nothing to do: a page returned to at 0 is drawn at 0", () => {
    // A "top" that served as a no-op let the Summary's focused row scroll itself into view on
    // the mount, so Back to a page left at 0 landed wherever that row was (337 px down).
    expect(docPosition(0)).toEqual<DocReturn>({ kind: "position", top: 0 });
  });
});

describe("anchorAt", () => {
  const ITEMS = [
    { id: "a.ts", top: 0 },
    { id: "b.ts", top: 400 },
    { id: "c.ts", top: 1300 },
  ];

  it("names the item holding the viewport's top edge, and how far into it the edge is", () => {
    expect(anchorAt(950, ITEMS)).toEqual({ path: "b.ts", offset: 550 });
  });

  it("an edge exactly on an item's top is that item at offset 0, not the one above's end", () => {
    expect(anchorAt(400, ITEMS)).toEqual({ path: "b.ts", offset: 0 });
  });

  it("past the last item's top is the last item", () => {
    expect(anchorAt(5000, ITEMS)).toEqual({ path: "c.ts", offset: 3700 });
  });

  it("above the first rendered item — the padding, or overscan not yet laid out — is the first, negative", () => {
    expect(anchorAt(10, [{ id: "b.ts", top: 400 }])).toEqual({ path: "b.ts", offset: -390 });
  });

  it("rounds to whole pixels, so two reads of an unmoved pane are the same anchor", () => {
    expect(anchorAt(950.4, ITEMS)).toEqual({ path: "b.ts", offset: 550 });
  });

  it("nothing rendered is no anchor rather than an invented one", () => {
    expect(anchorAt(950, [])).toBeNull();
  });
});

describe("docMountReturn", () => {
  const TOPS: DocTops = { summary: 640, guide: 3000 };

  it("serves the request the page was opened with", () => {
    const chapter: DocReturn = { kind: "chapter", layerId: "layer-9" };
    expect(docMountReturn("guide", { page: "guide", to: chapter }, TOPS)).toBe(chapter);
  });

  it("a bare remount restores that page's last reported position", () => {
    expect(docMountReturn("guide", null, TOPS)).toEqual<DocReturn>({ kind: "position", top: 3000 });
    expect(docMountReturn("summary", null, TOPS)).toEqual<DocReturn>({
      kind: "position",
      top: 640,
    });
    expect(docMountReturn("summary", null, NO_DOC_TOPS)).toEqual<DocReturn>({
      kind: "position",
      top: 0,
    });
  });

  it("a request made for the other page is not this one's to serve", () => {
    const request: PageReturn = { page: "guide", to: { kind: "position", top: 3000 } };
    expect(docMountReturn("summary", request, TOPS)).toEqual<DocReturn>({
      kind: "position",
      top: 640,
    });
  });
});

// What the store's clear guard is made of: it clears only the request the surface reports
// serving, so a jump the reader made in between survives.
describe("samePendingScroll", () => {
  const line: PendingScroll = { kind: "line", path: "src/app.ts", line: 40, side: "additions" };

  it("compares by value, not identity", () => {
    expect(samePendingScroll(line, { ...line })).toBe(true);
    expect(
      samePendingScroll({ kind: "comment", commentId: "c7" }, { kind: "comment", commentId: "c7" }),
    ).toBe(true);
  });

  it("tells a newer request apart, down to the side of the line", () => {
    expect(samePendingScroll(line, { ...line, line: 41 })).toBe(false);
    expect(samePendingScroll(line, { ...line, side: "deletions" })).toBe(false);
    expect(samePendingScroll(line, { ...line, path: "src/other.ts" })).toBe(false);
    expect(samePendingScroll(line, { kind: "comment", commentId: "c7" })).toBe(false);
  });

  it("tells two anchors apart by file and by offset", () => {
    const anchor: PendingScroll = { kind: "anchor", path: "src/app.ts", offset: 120 };
    expect(samePendingScroll(anchor, { kind: "anchor", path: "src/app.ts", offset: 120 })).toBe(
      true,
    );
    expect(samePendingScroll(anchor, { kind: "anchor", path: "src/app.ts", offset: 121 })).toBe(
      false,
    );
    expect(samePendingScroll(anchor, { kind: "file", path: "src/app.ts" })).toBe(false);
  });

  it("never reads a file request as the line request on the same path", () => {
    const file: PendingScroll = { kind: "file", path: "src/app.ts" };
    expect(samePendingScroll(file, { kind: "file", path: "src/app.ts" })).toBe(true);
    expect(samePendingScroll(file, { kind: "file", path: "src/other.ts" })).toBe(false);
    // Same path, different jump: clearing the coarse one on the precise one's report would
    // drop a reader's jump, which is the whole reason the clear compares by value.
    expect(samePendingScroll(file, line)).toBe(false);
    expect(samePendingScroll(line, file)).toBe(false);
  });
});

// The generic arm/coalesce/flush/cancel behaviour is covered once, on the shared primitive
// this wraps (`shared/debounce.test.ts`). What is left here is site-specific: that a capture
// commits at its own 150ms window (not main's 500ms write-back window) and that `notify`/
// `flush` reach `commit` at all.
describe("createScrollCapture", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("commits the latest of a burst after its own 150ms window, distinct from the 500ms write-back", () => {
    const commit = vi.fn<(scrollTop: number) => void>();
    const capture = createScrollCapture(commit);

    capture.notify(10);
    capture.notify(90);
    expect(commit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(SCROLL_CAPTURE_DEBOUNCE_MS);
    expect(commit).toHaveBeenCalledExactlyOnceWith(90);
  });

  it("flush commits a pending position immediately — the unmount/switch path", () => {
    const commit = vi.fn<(scrollTop: number) => void>();
    const capture = createScrollCapture(commit);

    capture.notify(555);
    capture.flush();
    expect(commit).toHaveBeenCalledExactlyOnceWith(555);

    // The timer was cleared, so no second commit fires on the trailing edge.
    vi.advanceTimersByTime(SCROLL_CAPTURE_DEBOUNCE_MS);
    expect(commit).toHaveBeenCalledTimes(1);
  });
});
