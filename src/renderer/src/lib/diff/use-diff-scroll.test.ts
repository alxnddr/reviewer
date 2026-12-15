import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CodeViewHandle } from "@pierre/diffs/react";
import type { CodeViewScrollTarget } from "@pierre/diffs";
import type { DiffSlot } from "../../../../shared/diff/comment-annotations";
import type { Comment } from "../../../../shared/review";
import type { CommentNavEntry } from "./comment-navigation";
import type { LivePosition } from "@/lib/history";
import type { PendingScroll } from "@/lib/scroll";
import { useDiffScroll, type DiffScroll, type DiffScrollOptions } from "./use-diff-scroll";

// oxlint-disable react-hooks/rules-of-hooks -- the hook is driven through the dispatcher below, not from a component

const react = vi.hoisted(() => {
  type Deps = readonly unknown[] | undefined;
  type Cell = { deps: Deps; value: unknown; cleanup: (() => void) | null };
  type Pending = { cell: Cell; create: () => (() => void) | void };

  const cells: Cell[] = [];
  const layout: Pending[] = [];
  const passive: Pending[] = [];
  let cursor = 0;

  function slot(deps: Deps): { cell: Cell; stale: boolean } {
    const index = cursor;
    cursor += 1;
    const previous = cells[index];
    if (previous === undefined) {
      const cell: Cell = { deps, value: undefined, cleanup: null };
      cells[index] = cell;
      return { cell, stale: true };
    }
    const before = previous.deps;
    const stale =
      deps === undefined ||
      before === undefined ||
      deps.length !== before.length ||
      deps.some((dep, at) => !Object.is(dep, before[at]));
    previous.deps = deps;
    return { cell: previous, stale };
  }

  function flush(queue: Pending[]): void {
    for (const { cell, create } of queue.splice(0)) {
      cell.cleanup?.();
      const cleanup = create();
      cell.cleanup = typeof cleanup === "function" ? cleanup : null;
    }
  }

  return {
    useRef<T>(initial: T): { current: T } {
      const { cell, stale } = slot([]);
      if (stale) {
        cell.value = { current: initial };
      }
      return cell.value as { current: T };
    },
    useMemo<T>(factory: () => T, deps: Deps): T {
      const { cell, stale } = slot(deps);
      if (stale) {
        cell.value = factory();
      }
      return cell.value as T;
    },
    useCallback<T>(callback: T, deps: Deps): T {
      const { cell, stale } = slot(deps);
      if (stale) {
        cell.value = callback;
      }
      return cell.value as T;
    },
    useEffect(create: () => (() => void) | void, deps: Deps): void {
      const { cell, stale } = slot(deps);
      if (stale) {
        passive.push({ cell, create });
      }
    },
    useLayoutEffect(create: () => (() => void) | void, deps: Deps): void {
      const { cell, stale } = slot(deps);
      if (stale) {
        layout.push({ cell, create });
      }
    },
    commit(render: () => void): void {
      cursor = 0;
      render();
      flush(layout);
      flush(passive);
    },
    unmount(): void {
      for (const cell of cells) {
        cell.cleanup?.();
      }
      cells.length = 0;
      layout.length = 0;
      passive.length = 0;
      cursor = 0;
    },
  };
});
vi.mock("react", () => react);

const INSTANT = { behavior: "instant" } as const;

let targets: CodeViewScrollTarget[] = [];
let onScrollTop = vi.fn<(scrollTop: number) => void>();
let onScrollServed = vi.fn<(pending: PendingScroll) => void>();
let handleRef: { current: CodeViewHandle<DiffSlot> | null };
let placeReader: (() => LivePosition) | null = null;
const SURFACE_ITEMS = new Set(["a.ts", "b.ts", "c.ts"]);

beforeEach(() => {
  react.unmount();
  targets = [];
  onScrollTop = vi.fn<(scrollTop: number) => void>();
  onScrollServed = vi.fn<(pending: PendingScroll) => void>();
  placeReader = null;
  handleRef = {
    current: {
      scrollTo: (target: CodeViewScrollTarget): void => {
        targets.push(target);
      },
      getItem: (id: string) => (SURFACE_ITEMS.has(id) ? { id } : undefined),
      getInstance: (): undefined => {},
    } as unknown as CodeViewHandle<DiffSlot>,
  };
});

function registerPlaceReader(reader: () => LivePosition): () => void {
  placeReader = reader;
  return () => {
    if (placeReader === reader) {
      placeReader = null;
    }
  };
}

function comment(id: string, file: string, line: number): Comment {
  return { id, file, side: "additions", startLine: line, endLine: line, body: "look here" };
}

function placed(id: string, path: string, line: number): CommentNavEntry {
  return { comment: comment(id, path, line), path, status: "placed", line };
}

function outdated(id: string, path: string): CommentNavEntry {
  return { comment: comment(id, path, 1), path, status: "outdated", line: null };
}

function focus(commentId: string): PendingScroll {
  return { kind: "comment", commentId };
}

const FIRST = placed("c1", "a.ts", 12);
const SECOND = placed("c2", "b.ts", 40);
const ENTRIES: CommentNavEntry[] = [FIRST, SECOND];

function commit(overrides: Partial<DiffScrollOptions> = {}): DiffScroll {
  let value: DiffScroll | undefined;
  react.commit(() => {
    value = useDiffScroll(handleRef, {
      restoreScrollTop: 0,
      selectedFilePath: null,
      pendingScroll: null,
      activeLayerId: null,
      entries: ENTRIES,
      onScrollTop,
      onScrollServed,
      registerPlaceReader,
      ...overrides,
    });
  });
  if (value === undefined) {
    throw new Error("the hook did not run");
  }
  return value;
}

describe("useDiffScroll", () => {
  it("restores the persisted position on mount, and nothing else scrolls", () => {
    commit({ restoreScrollTop: 320, selectedFilePath: "b.ts" });

    expect(targets).toEqual([{ type: "position", position: 320, ...INSTANT }]);
  });

  it("serves a comment focused before this surface existed — a page's click", () => {
    commit({ restoreScrollTop: 320, selectedFilePath: "b.ts", pendingScroll: focus("c2") });

    expect(targets).toEqual([
      { type: "line", id: "b.ts", lineNumber: 40, side: "additions", align: "center", ...INSTANT },
    ]);
    expect(onScrollServed.mock.calls).toEqual([[focus("c2")]]);
  });

  it("keeps the reader's place on a remount with nothing outstanding — the tab bounce", () => {
    commit({ selectedFilePath: "b.ts", pendingScroll: focus("c2") });
    react.unmount();
    targets = [];
    commit({ restoreScrollTop: 900, selectedFilePath: "b.ts", pendingScroll: null });

    expect(targets).toEqual([{ type: "position", position: 900, ...INSTANT }]);
  });

  it("jumps to the focused file when no position was recorded", () => {
    commit({ selectedFilePath: "b.ts" });

    expect(targets).toEqual([{ type: "item", id: "b.ts", align: "start", ...INSTANT }]);
  });

  it("re-committing the mount's own values scrolls nothing", () => {
    commit({ restoreScrollTop: 320, selectedFilePath: "b.ts" });
    targets = [];
    commit({ restoreScrollTop: 320, selectedFilePath: "b.ts" });

    expect(targets).toEqual([]);
  });

  it("focuses a comment's line rather than jumping to its file", () => {
    commit();
    targets = [];
    commit({ pendingScroll: focus("c2"), selectedFilePath: "b.ts" });

    expect(targets).toEqual([
      { type: "line", id: "b.ts", lineNumber: 40, side: "additions", align: "center", ...INSTANT },
    ]);
    expect(onScrollServed.mock.calls).toEqual([[focus("c2")]]);
  });

  it("serves a file picked on the mount that is the click, over the recorded position", () => {
    const file: PendingScroll = { kind: "file", path: "b.ts" };
    commit({ pendingScroll: file, selectedFilePath: "b.ts", restoreScrollTop: 320 });

    expect(targets).toEqual([{ type: "item", id: "b.ts", align: "start", ...INSTANT }]);
    expect(onScrollServed.mock.calls).toEqual([[file]]);
  });

  it("claims the file jump, so a file request scrolls once and not twice", () => {
    commit({ selectedFilePath: "a.ts" });
    targets = [];
    commit({ pendingScroll: { kind: "file", path: "b.ts" }, selectedFilePath: "b.ts" });

    expect(targets).toEqual([{ type: "item", id: "b.ts", align: "start", ...INSTANT }]);
  });

  it("serves a line request outright, and claims the file jump so only it fires", () => {
    const line: PendingScroll = { kind: "line", path: "b.ts", line: 44, side: "deletions" };
    commit({ pendingScroll: line, selectedFilePath: "b.ts", restoreScrollTop: 320 });

    expect(targets).toEqual([
      { type: "line", id: "b.ts", lineNumber: 44, side: "deletions", align: "center", ...INSTANT },
    ]);
    expect(onScrollServed.mock.calls).toEqual([[line]]);
  });

  it("brings an outdated comment's file to the top — it has no line to centre", () => {
    commit();
    targets = [];
    commit({
      pendingScroll: focus("c3"),
      selectedFilePath: "c.ts",
      entries: [...ENTRIES, outdated("c3", "c.ts")],
    });

    expect(targets).toEqual([{ type: "item", id: "c.ts", align: "start", ...INSTANT }]);
  });

  it("still jumps when the file changes on its own", () => {
    commit();
    targets = [];
    commit({ selectedFilePath: "b.ts" });
    expect(targets).toEqual([{ type: "item", id: "b.ts", align: "start", ...INSTANT }]);

    targets = [];
    commit({ selectedFilePath: "b.ts" });
    expect(targets).toEqual([]);
  });

  it("ignores a focused id no entry hosts, and leaves the file jump to run", () => {
    commit();
    targets = [];
    commit({ pendingScroll: focus("gone"), selectedFilePath: "b.ts" });

    expect(targets).toEqual([{ type: "item", id: "b.ts", align: "start", ...INSTANT }]);
    expect(onScrollServed.mock.calls).toEqual([[focus("gone")]]);
  });

  it("resets to the top when the soloed layer changes", () => {
    commit();
    targets = [];
    commit({ activeLayerId: "layer-1" });
    expect(targets).toEqual([{ type: "position", position: 0, ...INSTANT }]);

    targets = [];
    commit({ activeLayerId: "layer-1" });
    expect(targets).toEqual([]);

    commit({ activeLayerId: null });
    expect(targets).toEqual([{ type: "position", position: 0, ...INSTANT }]);
  });

  it("serves an anchor as the anchored item plus the offset into it", () => {
    const anchor: PendingScroll = { kind: "anchor", path: "b.ts", offset: 640 };
    commit({ pendingScroll: anchor, selectedFilePath: "a.ts", restoreScrollTop: 320 });

    expect(targets).toEqual([
      { type: "item", id: "b.ts", align: "start", offset: -640, ...INSTANT },
    ]);
    expect(onScrollServed.mock.calls).toEqual([[anchor]]);
  });

  it("claims the focus the return restored, so the file jump does not follow it", () => {
    commit({ selectedFilePath: "c.ts" });
    targets = [];
    commit({
      pendingScroll: { kind: "anchor", path: "b.ts", offset: 12 },
      selectedFilePath: "a.ts",
    });

    expect(targets).toEqual([
      { type: "item", id: "b.ts", align: "start", offset: -12, ...INSTANT },
    ]);
  });

  it("falls back to the focused file when the anchored one is no longer on the surface", () => {
    commit({
      pendingScroll: { kind: "anchor", path: "gone.ts", offset: 99 },
      selectedFilePath: "a.ts",
    });

    expect(targets).toEqual([{ type: "item", id: "a.ts", align: "start", ...INSTANT }]);
  });

  it("a request that arrives with a layer change outranks the reset to the top", () => {
    commit({ activeLayerId: "layer-1" });
    targets = [];
    const anchor: PendingScroll = { kind: "anchor", path: "b.ts", offset: 300 };
    commit({ activeLayerId: "layer-2", pendingScroll: anchor });

    expect(targets).toEqual([
      { type: "item", id: "b.ts", align: "start", offset: -300, ...INSTANT },
    ]);

    targets = [];
    commit({ activeLayerId: "layer-2", pendingScroll: null });
    expect(targets).toEqual([]);
  });

  it("lends the store a reader for the life of the mount", () => {
    commit();
    expect(placeReader?.()).toEqual<LivePosition>({ kind: "diff", anchor: null });

    react.unmount();
    expect(placeReader).toBeNull();
  });

  it("captures the reader's scroll, and flushes the last one on unmount", () => {
    const scroll = commit();
    scroll.onScroll(180);
    scroll.onScroll(240);
    expect(onScrollTop).not.toHaveBeenCalled();

    react.unmount();
    expect(onScrollTop.mock.calls).toEqual([[240]]);
  });

  it("never captures a soloed layer's scroll — it is derived view state", () => {
    const scroll = commit({ activeLayerId: "layer-1" });
    scroll.onScroll(180);

    react.unmount();
    expect(onScrollTop).not.toHaveBeenCalled();
  });

  it("re-centres on demand without a new request", () => {
    const scroll = commit({ pendingScroll: focus("c1") });
    targets = [];
    scroll.scrollToComment(FIRST);
    scroll.scrollToComment(FIRST);

    expect(targets).toEqual([
      { type: "line", id: "a.ts", lineNumber: 12, side: "additions", align: "center", ...INSTANT },
      { type: "line", id: "a.ts", lineNumber: 12, side: "additions", align: "center", ...INSTANT },
    ]);
  });
});
