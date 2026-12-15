import type {
  CodeViewDiffItem,
  CodeViewLineSelection,
  DiffLineAnnotation,
  Hunk,
} from "@pierre/diffs";
import type { Comment, CommentProse, ReviewAnchor, ReviewSide } from "../review";
import { fnv1a } from "../fingerprint";
import { discardOf, type CommentDiscard, type CommentDiscards } from "../comment-discard";
import { filesByAnchorPath, type PatchFile } from "./patch";
import { resolveAnchor } from "./anchor";
import { hunkSpan } from "./walk";
import type { MovedBlock } from "./moved";
import { movedAnnotationsByFile, movedSlotKey, type MovedSlot } from "./moved-annotations";

export type CommentSlot =
  | {
      kind: "comment";
      comment: Comment;
      outdated: boolean;
      editing: CommentProse | null;
      twoColumn: boolean;
      discard: CommentDiscard | null;
    }
  | { kind: "draft"; anchor: ReviewAnchor; twoColumn: boolean };

export type DiffSlot = CommentSlot | MovedSlot;

// Pierre draws split only when both sides exist, so a one-sided file stays single-column in split mode.
function rendersTwoColumns(file: PatchFile, diffStyle: "split" | "unified"): boolean {
  if (diffStyle === "unified") {
    return false;
  }
  const type = file.fileDiff.type;
  return type === "change" || type === "rename-changed";
}

export type CommentDraft = { fileId: string; anchor: ReviewAnchor };

export type CommentEditTarget = { commentId: string; field: CommentProse };

export type CommentUiState = { editing: CommentEditTarget | null; draft: CommentDraft | null };

// CodeView re-renders an item only when its version changes.
function annotationsVersion(
  annotations: readonly DiffLineAnnotation<DiffSlot>[],
  collapsed: boolean,
): number {
  return fnv1a(
    `${collapsed ? "1" : "0"}\n${annotations.map((annotation) => slotKey(annotation)).join("\n")}`,
  );
}

function slotKey(annotation: DiffLineAnnotation<DiffSlot>): string {
  const slot = annotation.metadata;
  switch (slot.kind) {
    case "comment":
      return `c|${annotation.side}|${annotation.lineNumber}|${slot.comment.id}|${slot.outdated ? 1 : 0}|${slot.editing ?? ""}|${slot.twoColumn ? 1 : 0}|${JSON.stringify([slot.comment.body, slot.comment.postable ?? null, slot.discard])}`;
    case "draft":
      return `d|${annotation.side}|${annotation.lineNumber}|${slot.anchor.startLine}-${slot.anchor.endLine}|${slot.twoColumn ? 1 : 0}`;
    case "moved":
      return movedSlotKey({ ...annotation, metadata: slot });
  }
}

export function groupByFile(
  files: readonly PatchFile[],
  comments: readonly Comment[],
): Map<string, Comment[]> {
  const fileByPath = filesByAnchorPath(files);
  const byFile = new Map<string, Comment[]>();
  for (const comment of comments) {
    const file = fileByPath.get(comment.file);
    if (file === undefined) {
      continue;
    }
    const list = byFile.get(file.path);
    if (list === undefined) {
      byFile.set(file.path, [comment]);
    } else {
      list.push(comment);
    }
  }
  return byFile;
}

export type DiffItemsInput = {
  files: readonly PatchFile[];
  comments: readonly Comment[];
  ui: CommentUiState;
  frozen: boolean;
  diffStyle: "split" | "unified";
  collapsedPaths: ReadonlySet<string>;
  discards: CommentDiscards;
  movedBlocks: readonly MovedBlock[];
};

export function buildDiffItems(input: DiffItemsInput): CodeViewDiffItem<DiffSlot>[] {
  const { files, comments, ui, frozen, diffStyle, collapsedPaths, discards, movedBlocks } = input;
  const byFile = groupByFile(files, comments);
  const movedByFile = movedAnnotationsByFile(movedBlocks, new Set(files.map((file) => file.path)));
  return files.map((file) => {
    const twoColumn = rendersTwoColumns(file, diffStyle);
    const collapsed = collapsedPaths.has(file.path);
    const annotations: DiffLineAnnotation<DiffSlot>[] = [...(movedByFile.get(file.path) ?? [])];
    for (const comment of byFile.get(file.path) ?? []) {
      const resolution = resolveAnchor(
        comment,
        frozen ? { kind: "frozen" } : { kind: "derived", file: file.fileDiff },
      );
      annotations.push({
        side: comment.side,
        lineNumber: resolution.status === "placed" ? resolution.line : 0,
        metadata: {
          kind: "comment",
          comment,
          outdated: resolution.status === "outdated",
          editing: ui.editing?.commentId === comment.id ? ui.editing.field : null,
          twoColumn,
          discard: discardOf(discards, comment),
        },
      });
    }
    if (ui.draft !== null && ui.draft.fileId === file.path) {
      annotations.push({
        side: ui.draft.anchor.side,
        lineNumber: ui.draft.anchor.startLine,
        metadata: { kind: "draft", anchor: ui.draft.anchor, twoColumn },
      });
    }
    return {
      id: file.path,
      type: "diff",
      fileDiff: file.fileDiff,
      annotations,
      collapsed,
      version: annotationsVersion(annotations, collapsed),
    };
  });
}

export function reuseUnchangedItems(
  previous: readonly CodeViewDiffItem<DiffSlot>[],
  next: CodeViewDiffItem<DiffSlot>[],
): readonly CodeViewDiffItem<DiffSlot>[] {
  const byId = new Map(previous.map((item) => [item.id, item]));
  let allReused = previous.length === next.length;
  const merged = next.map((item, index) => {
    const before = byId.get(item.id);
    if (before !== undefined && sameItem(before, item)) {
      if (previous[index] !== before) {
        allReused = false;
      }
      return before;
    }
    allReused = false;
    return item;
  });
  return allReused ? previous : merged;
}

function sameItem(a: CodeViewDiffItem<DiffSlot>, b: CodeViewDiffItem<DiffSlot>): boolean {
  if (
    a.type !== b.type ||
    a.fileDiff !== b.fileDiff ||
    a.collapsed !== b.collapsed ||
    a.version !== b.version
  ) {
    return false;
  }
  const left = a.annotations ?? [];
  const right = b.annotations ?? [];
  return (
    left.length === right.length &&
    left.every(
      (annotation, index) =>
        annotation.side === right[index]?.side &&
        annotation.lineNumber === right[index]?.lineNumber &&
        shallowEqual(annotation.metadata, right[index]?.metadata),
    )
  );
}

function shallowEqual(a: object | undefined, b: object | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (a === undefined || b === undefined) {
    return false;
  }
  const right = new Map(Object.entries(b));
  const left = Object.entries(a);
  return (
    left.length === right.size &&
    left.every(([key, value]) => right.has(key) && Object.is(value, right.get(key)))
  );
}

export function unplaceableComments(
  files: readonly PatchFile[],
  comments: readonly Comment[],
): Comment[] {
  const present = filesByAnchorPath(files);
  return comments.filter((comment) => !present.has(comment.file));
}

export function anchorFromLine(
  fileId: string,
  lineNumber: number,
  side: ReviewSide,
): ReviewAnchor | null {
  if (lineNumber < 1) {
    return null;
  }
  return { file: fileId, side, startLine: lineNumber, endLine: lineNumber };
}

export function anchorFromRange(
  fileId: string,
  startLine: number,
  endLine: number,
  side: ReviewSide,
): ReviewAnchor | null {
  if (startLine < 1 || endLine < 1) {
    return null;
  }
  return {
    file: fileId,
    side,
    startLine: Math.min(startLine, endLine),
    endLine: Math.max(startLine, endLine),
  };
}

type SelectedRange = { startLine: number; endLine: number; side: ReviewSide };

export function selectionRange(
  selection: CodeViewLineSelection | null,
  fileId: string,
): SelectedRange | null {
  if (selection === null || selection.id !== fileId) {
    return null;
  }
  const { start, end, side, endSide } = selection.range;
  if (start === end) {
    return null;
  }
  if (side !== "additions" && side !== "deletions") {
    return null;
  }
  if (endSide !== undefined && endSide !== side) {
    return null;
  }
  return { startLine: Math.min(start, end), endLine: Math.max(start, end), side };
}

export type HoveredLine = { lineNumber: number; side: ReviewSide };

function clampToHunk(range: SelectedRange, line: number, hunks: readonly Hunk[]): SelectedRange {
  const holder = hunks.find((hunk) => {
    const span = hunkSpan(hunk, range.side);
    return span.start <= line && line <= span.end;
  });
  if (holder === undefined) {
    return range;
  }
  const span = hunkSpan(holder, range.side);
  return {
    ...range,
    startLine: Math.max(range.startLine, span.start),
    endLine: Math.min(range.endLine, span.end),
  };
}

export function pickAddAnchor(
  fileId: string,
  hovered: HoveredLine | null,
  selection: CodeViewLineSelection | null,
  hunks: readonly Hunk[],
): ReviewAnchor | null {
  const range = selectionRange(selection, fileId);
  const clickBelongsToRange =
    range !== null &&
    (hovered === null ||
      (hovered.side === range.side &&
        hovered.lineNumber >= range.startLine &&
        hovered.lineNumber <= range.endLine));
  if (range !== null && clickBelongsToRange) {
    const clamped = clampToHunk(range, hovered?.lineNumber ?? range.startLine, hunks);
    return anchorFromRange(fileId, clamped.startLine, clamped.endLine, clamped.side);
  }
  if (hovered === null) {
    return null;
  }
  return anchorFromLine(fileId, hovered.lineNumber, hovered.side);
}
