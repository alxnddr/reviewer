import type { CodeViewScrollTarget } from "@pierre/diffs";
import type { CodeViewHandle } from "@pierre/diffs/react";
import { assertNever } from "../../../../shared/assert";
import type { DiffSlot } from "../../../../shared/diff/comment-annotations";
import type { ReviewSide } from "../../../../shared/review";
import { anchorAt, type DiffAnchor, type PendingScroll, type ScrollRestore } from "@/lib/scroll";
import type { CommentNavEntry } from "./comment-navigation";

type Handle = CodeViewHandle<DiffSlot>;

export function itemTarget(path: string): CodeViewScrollTarget {
  return { type: "item", id: path, align: "start", behavior: "instant" };
}

function lineTarget(path: string, lineNumber: number, side: ReviewSide): CodeViewScrollTarget {
  return { type: "line", id: path, lineNumber, side, align: "center", behavior: "instant" };
}

export function commentTarget(entry: CommentNavEntry): CodeViewScrollTarget {
  return entry.status === "placed" && entry.line !== null
    ? lineTarget(entry.path, entry.line, entry.comment.side)
    : itemTarget(entry.path);
}

export function readAnchor(handle: Handle): DiffAnchor | null {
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
  handle: Handle,
  anchor: DiffAnchor,
  focusedPath: string | null,
): CodeViewScrollTarget {
  if (handle.getItem(anchor.path) !== undefined) {
    // Pierre resolves an item target to top − offset.
    return {
      type: "item",
      id: anchor.path,
      align: "start",
      offset: -anchor.offset,
      behavior: "instant",
    };
  }
  if (focusedPath !== null && handle.getItem(focusedPath) !== undefined) {
    return itemTarget(focusedPath);
  }
  return { type: "position", position: 0, behavior: "instant" };
}

type RestoreAim = { target: CodeViewScrollTarget; hold: boolean };

export function restoreAim(restore: ScrollRestore): RestoreAim | null {
  switch (restore.kind) {
    case "comment":
    case "file":
    case "line":
    case "anchor":
    case "none":
      return null;
    case "position":
      return {
        target: { type: "position", position: restore.position, behavior: "instant" },
        hold: true,
      };
    case "item":
      // Not held: a saved scroll of 0 lands here too, and holding would pull a reader at the top down.
      return { target: itemTarget(restore.filePath), hold: false };
    default:
      return assertNever(restore);
  }
}

type PendingAimInput = {
  handle: Handle | null;
  pending: PendingScroll;
  entries: readonly CommentNavEntry[];
  selectedPath: string | null;
};

type PendingAim = { path: string | null; target: CodeViewScrollTarget | null };

export function pendingAim({
  handle,
  pending,
  entries,
  selectedPath,
}: PendingAimInput): PendingAim | null {
  switch (pending.kind) {
    case "comment": {
      const entry = entries.find((candidate) => candidate.comment.id === pending.commentId);
      return entry === undefined ? null : { path: entry.path, target: commentTarget(entry) };
    }
    case "file":
      return { path: pending.path, target: itemTarget(pending.path) };
    case "line":
      return { path: pending.path, target: lineTarget(pending.path, pending.line, pending.side) };
    case "anchor":
      return {
        path: selectedPath,
        target: handle === null ? null : anchorTarget(handle, pending, selectedPath),
      };
    default:
      return assertNever(pending);
  }
}
