import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import type { CodeViewScrollTarget } from "@pierre/diffs";
import type { CodeViewHandle } from "@pierre/diffs/react";
import type { DiffSlot } from "../../../../shared/diff/comment-annotations";
import type { CommentNavEntry } from "./comment-navigation";
import { capturesScroll } from "../../../../shared/layers";
import type { LivePosition } from "@/lib/history";
import { createScrollCapture, planScrollRestore, type PendingScroll } from "@/lib/scroll";
import { commentTarget, itemTarget, pendingAim, readAnchor, restoreAim } from "./scroll-targets";

type Handle = RefObject<CodeViewHandle<DiffSlot> | null>;

// CodeView first lays out from estimated heights and clamps targets to that layout; a served
// target is re-aimed on each resize until measured, the reader scrolls, or this passes.
const AIM_SETTLE_MS = 1500;

type HeldAim = { release: () => void; restore: boolean };

// The events CodeView itself treats as the reader taking the scroll.
const READER_SCROLL_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

function holdOn(
  handle: CodeViewHandle<DiffSlot>,
  target: CodeViewScrollTarget,
  onRelease: (release: () => void) => void,
): (() => void) | null {
  const root = handle.getInstance()?.getContainerElement();
  const content = root?.firstElementChild;
  if (root === undefined || content == null) {
    return null;
  }
  const observer = new ResizeObserver(() => handle.scrollTo(target));
  const settle = { timer: 0 };
  const release = (): void => {
    observer.disconnect();
    clearTimeout(settle.timer);
    for (const type of READER_SCROLL_EVENTS) {
      root.removeEventListener(type, release);
    }
    onRelease(release);
  };
  settle.timer = window.setTimeout(release, AIM_SETTLE_MS);
  for (const type of READER_SCROLL_EVENTS) {
    root.addEventListener(type, release, { passive: true });
  }
  observer.observe(content);
  return release;
}

type HeldAimControls = {
  holdingRestore: () => boolean;
  scrollNow: (target: CodeViewScrollTarget) => void;
  aimAt: (target: CodeViewScrollTarget, restore: boolean) => void;
};

function useHeldAim(handleRef: Handle): HeldAimControls {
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
      if (handle === null) {
        return;
      }
      const release = holdOn(handle, target, (released) => {
        if (held.current?.release === released) {
          held.current = null;
        }
      });
      if (release !== null) {
        held.current = { release, restore };
      }
    },
    [handleRef, scrollNow],
  );
  useEffect(() => () => held.current?.release(), []);
  const holdingRestore = useCallback((): boolean => held.current?.restore === true, []);
  return { holdingRestore, scrollNow, aimAt };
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
  const { holdingRestore, scrollNow, aimAt } = useHeldAim(handleRef);

  useLayoutEffect(() => {
    const aim = restoreAim(planScrollRestore(restoreScrollTop, selectedFilePath, pendingScroll));
    if (aim?.hold === true) {
      aimAt(aim.target, true);
    } else if (aim !== null) {
      scrollNow(aim.target);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- mount-once: a mount is an activation (the view is keyed per session)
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

  // Declared before the file-jump effect so it claims lastJumpedPath first (React runs effects in order).
  useLayoutEffect(() => {
    if (pendingScroll === null) {
      return;
    }
    onScrollServed(pendingScroll);
    const aim = pendingAim({
      handle: handleRef.current,
      pending: pendingScroll,
      entries,
      selectedPath: selectedFileRef.current,
    });
    if (aim === null) {
      return;
    }
    lastJumpedPath.current = aim.path;
    if (aim.target !== null) {
      aimAt(aim.target, false);
    }
  }, [pendingScroll, entries, handleRef, aimAt, onScrollServed]);

  useEffect(() => {
    if (selectedFilePath === lastJumpedPath.current) {
      return;
    }
    lastJumpedPath.current = selectedFilePath;
    if (selectedFilePath !== null) {
      scrollNow(itemTarget(selectedFilePath));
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
    // A request in this commit outranks the layer's reset to the top.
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
      // A held restore lands CodeView's sticky-header height above the target; capturing it would creep.
      if (capturesScroll(activeLayerIdRef.current) && !holdingRestore()) {
        capture.notify(scrollTop);
      }
    },
    [capture, holdingRestore],
  );

  return { scrollToComment, onScroll };
}
