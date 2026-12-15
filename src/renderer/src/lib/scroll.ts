import { createDebouncer } from "../../../shared/debounce";
import type { ReviewSide } from "../../../shared/review";

export type PendingScroll =
  | { kind: "comment"; commentId: string }
  | { kind: "file"; path: string }
  | ({ kind: "line" } & LineTarget)
  | ({ kind: "anchor" } & DiffAnchor);

// An offset into a named item, not a raw scrollTop: a remounted CodeView estimates the heights above it.
export type DiffAnchor = { path: string; offset: number };

export function anchorAt(
  scrollTop: number,
  items: readonly { id: string; top: number }[],
): DiffAnchor | null {
  let anchor = items[0];
  if (anchor === undefined) {
    return null;
  }
  for (const item of items) {
    if (item.top > scrollTop) {
      break;
    }
    anchor = item;
  }
  return { path: anchor.id, offset: Math.round(scrollTop - anchor.top) };
}

export type LineTarget = { path: string; line: number; side: ReviewSide };

export function samePendingScroll(a: PendingScroll, b: PendingScroll): boolean {
  switch (a.kind) {
    case "comment":
      return b.kind === "comment" && a.commentId === b.commentId;
    case "file":
      return b.kind === "file" && a.path === b.path;
    case "line":
      return b.kind === "line" && a.path === b.path && a.line === b.line && a.side === b.side;
    case "anchor":
      return b.kind === "anchor" && a.path === b.path && a.offset === b.offset;
  }
}

export type ScrollRestore =
  | PendingScroll
  | { kind: "position"; position: number }
  | { kind: "item"; filePath: string }
  | { kind: "none" };

export function planScrollRestore(
  scrollTop: number,
  selectedFilePath: string | null,
  pending: PendingScroll | null,
): ScrollRestore {
  if (pending !== null) {
    return pending;
  }
  if (scrollTop > 0) {
    return { kind: "position", position: scrollTop };
  }
  if (selectedFilePath !== null) {
    return { kind: "item", filePath: selectedFilePath };
  }
  return { kind: "none" };
}

export type DocPage = "summary" | "guide";

export type DocTops = { readonly summary: number; readonly guide: number };

export const NO_DOC_TOPS: DocTops = { summary: 0, guide: 0 };

export type DocReturn = { kind: "position"; top: number } | { kind: "chapter"; layerId: string };

export type PageReturn = { page: DocPage; to: DocReturn };

export function planDocReturn(
  page: DocPage,
  tops: DocTops,
  activeLayerId: string | null,
): PageReturn {
  if (page === "guide" && activeLayerId !== null) {
    return { page, to: { kind: "chapter", layerId: activeLayerId } };
  }
  return { page, to: docPosition(tops[page]) };
}

export function docPosition(top: number): DocReturn {
  return { kind: "position", top };
}

export function docMountReturn(
  page: DocPage,
  request: PageReturn | null,
  tops: DocTops,
): DocReturn {
  return request !== null && request.page === page ? request.to : docPosition(tops[page]);
}

export const SCROLL_CAPTURE_DEBOUNCE_MS = 150;

type ScrollCapture = {
  notify: (scrollTop: number) => void;
  flush: () => void;
};

export function createScrollCapture(
  commit: (scrollTop: number) => void,
  delayMs: number = SCROLL_CAPTURE_DEBOUNCE_MS,
): ScrollCapture {
  const debouncer = createDebouncer<number>({ delayMs, onFire: commit });
  return {
    notify: (scrollTop) => debouncer.notify(scrollTop),
    flush: () => debouncer.flush(),
  };
}
