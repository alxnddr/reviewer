import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import type { CodeViewScrollTarget } from "@pierre/diffs";
import type { CodeViewHandle } from "@pierre/diffs/react";
import type { DiffSlot } from "../../../../shared/diff/comment-annotations";
import type { CommentNavEntry } from "./comment-navigation";
import { assertNever } from "../../../../shared/assert";
import { capturesScroll } from "../../../../shared/layers";
import type { LivePosition } from "@/lib/history";
import {
  anchorAt,
  createScrollCapture,
  planScrollRestore,
  type DiffAnchor,
  type PendingScroll,
} from "@/lib/scroll";

const AIM_SETTLE_MS = 1500;

type HeldAim = { release: () => void; restore: boolean };

const READER_SCROLL_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

function commentTarget(entry: CommentNavEntry): CodeViewScrollTarget {
  if (entry.status === "placed" && entry.line !== null) {
    return {
      type: "line",
      id: entry.path,
      lineNumber: entry.line,
      side: entry.comment.side,
      align: "center",
      behavior: "instant",
    };
  }
  return { type: "item", id: entry.path, align: "start", behavior: "instant" };
}

export type DiffScrollOptions = {
  restoreScrollTop: number;
  selectedFilePath: string | null;
  pendingScroll: PendingScroll | null;
  activeLayerId: string | null;
  entries: readonly CommentNavEntry[];
  onScrollTop: (scrollTop: number) => void;
  onScrollServed: (pending: PendingScroll) => void;
  registerPlaceReader: (reader: () => LivePosition) => () => void;
};

export type DiffScroll = {
  scrollToComment: (entry: CommentNavEntry) => void;
  onScroll: (scrollTop: number) => void;
};

export function useDiffScroll(
  handleRef: RefObject<CodeViewHandle<DiffSlot> | null>,
  {
    restoreScrollTop,
    selectedFilePath,
    pendingScroll,
    activeLayerId,
    entries,
    onScrollTop,
    onScrollServed,
    registerPlaceReader,
  }: DiffScrollOptions,
): DiffScroll {
  const held = useRef<HeldAim | null>(null);
  const scrollNow = useCallback(
    (target: CodeViewScrollTarget): void => {
      held.current?.release();
      held.current = null;
      handleRef.current?.scrollTo(target);
    },
    [handleRef],
  );
  const aimAt = useCallback(
    (target: CodeViewScrollTarget, restore: boolean): void => {
      scrollNow(target);
      const handle = handleRef.current;
      const root = handle?.getInstance()?.getContainerElement();
      const content = root?.firstElementChild;
      if (handle == null || root === undefined || content == null) {
        return;
      }
      const observer = new ResizeObserver(() => handle.scrollTo(target));
      const settle = { timer: 0 };
      const release = (): void => {
        observer.disconnect();
        clearTimeout(settle.timer);
        for (const type of READER_SCROLL_EVENTS) {
          root.removeEventListener(type, release);
        }
        if (held.current?.release === release) {
          held.current = null;
        }
      };
      settle.timer = window.setTimeout(release, AIM_SETTLE_MS);
      for (const type of READER_SCROLL_EVENTS) {
        root.addEventListener(type, release, { passive: true });
      }
      observer.observe(content);
      held.current = { release, restore };
    },
    [handleRef, scrollNow],
  );
  useEffect(() => () => held.current?.release(), []);

  // oxlint-disable react-hooks/exhaustive-deps -- the empty deps are the design stated above: a mount-once activation snapshot, not a subscription to the props it reads
  useLayoutEffect(() => {
    const restore = planScrollRestore(restoreScrollTop, selectedFilePath, pendingScroll);
    switch (restore.kind) {
      case "comment":
      case "file":
      case "line":
      case "anchor":
        return;
      case "position":
        aimAt({ type: "position", position: restore.position, behavior: "instant" }, true);
        return;
      case "item":
        scrollNow({
          type: "item",
          id: restore.filePath,
          align: "start",
          behavior: "instant",
        });
        return;
      case "none":
        return;
      default:
        return assertNever(restore);
    }
  }, []);

  const lastJumpedPath = useRef(selectedFilePath);
  const selectedFileRef = useRef(selectedFilePath);
  selectedFileRef.current = selectedFilePath;

  const scrollToComment = useCallback(
    (entry: CommentNavEntry): void => {
      scrollNow(commentTarget(entry));
    },
    [scrollNow],
  );

  useLayoutEffect(() => {
    if (pendingScroll === null) {
      return;
    }
    onScrollServed(pendingScroll);
    switch (pendingScroll.kind) {
      case "comment": {
        const entry = entries.find((candidate) => candidate.comment.id === pendingScroll.commentId);
        if (entry === undefined) {
          return;
        }
        lastJumpedPath.current = entry.path;
        aimAt(commentTarget(entry), false);
        return;
      }
      case "file": {
        lastJumpedPath.current = pendingScroll.path;
        aimAt(
          {
            type: "item",
            id: pendingScroll.path,
            align: "start",
            behavior: "instant",
          },
          false,
        );
        return;
      }
      case "line": {
        lastJumpedPath.current = pendingScroll.path;
        aimAt(
          {
            type: "line",
            id: pendingScroll.path,
            lineNumber: pendingScroll.line,
            side: pendingScroll.side,
            align: "center",
            behavior: "instant",
          },
          false,
        );
        return;
      }
      case "anchor": {
        lastJumpedPath.current = selectedFileRef.current;
        const handle = handleRef.current;
        if (handle !== null) {
          aimAt(anchorTarget(handle, pendingScroll, selectedFileRef.current), false);
        }
        return;
      }
      default:
        return assertNever(pendingScroll);
    }
  }, [pendingScroll, entries, handleRef, aimAt, onScrollServed]);

  useEffect(() => {
    if (selectedFilePath === lastJumpedPath.current) {
      return;
    }
    lastJumpedPath.current = selectedFilePath;
    if (selectedFilePath !== null) {
      scrollNow({
        type: "item",
        id: selectedFilePath,
        align: "start",
        behavior: "instant",
      });
    }
  }, [scrollNow, selectedFilePath]);

  const activeLayerIdRef = useRef(activeLayerId);
  activeLayerIdRef.current = activeLayerId;
  const lastLayerId = useRef(activeLayerId);
  useLayoutEffect(() => {
    if (activeLayerId === lastLayerId.current) {
      return;
    }
    lastLayerId.current = activeLayerId;
    if (pendingScroll !== null) {
      return;
    }
    scrollNow({ type: "position", position: 0, behavior: "instant" });
  }, [scrollNow, activeLayerId, pendingScroll]);

  useEffect(
    () =>
      registerPlaceReader(() => ({
        kind: "diff",
        anchor: handleRef.current === null ? null : readAnchor(handleRef.current),
      })),
    [registerPlaceReader, handleRef],
  );

  const capture = useMemo(() => createScrollCapture(onScrollTop), [onScrollTop]);
  useEffect(() => () => capture.flush(), [capture]);

  const onScroll = useCallback(
    (scrollTop: number): void => {
      if (capturesScroll(activeLayerIdRef.current) && held.current?.restore !== true) {
        capture.notify(scrollTop);
      }
    },
    [capture],
  );

  return { scrollToComment, onScroll };
}

function readAnchor(handle: CodeViewHandle<DiffSlot>): DiffAnchor | null {
  const instance = handle.getInstance();
  if (instance === undefined) {
    return null;
  }
  const items: { id: string; top: number }[] = [];
  for (const item of instance.getRenderedItems()) {
    const top = instance.getTopForItem(item.id);
    if (top !== undefined) {
      items.push({ id: item.id, top });
    }
  }
  return anchorAt(instance.getScrollTop(), items);
}

function anchorTarget(
  handle: CodeViewHandle<DiffSlot>,
  anchor: DiffAnchor,
  focusedPath: string | null,
): CodeViewScrollTarget {
  if (handle.getItem(anchor.path) !== undefined) {
    return {
      type: "item",
      id: anchor.path,
      align: "start",
      offset: -anchor.offset,
      behavior: "instant",
    };
  }
  if (focusedPath !== null && handle.getItem(focusedPath) !== undefined) {
    return { type: "item", id: focusedPath, align: "start", behavior: "instant" };
  }
  return { type: "position", position: 0, behavior: "instant" };
}
