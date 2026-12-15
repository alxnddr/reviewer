import { assertNever } from "../../../shared/assert";
import { clamp } from "../../../shared/clamp";
import { countLabel } from "../../../shared/plural";
import type { CommitSelection, CommitSha, LogEntry } from "../../../shared/git";
import { shortSha as abbreviate } from "./refs";

export type BrushRange = { anchor: number; focus: number };

export type BrushAction =
  | { type: "set"; index: number }
  | { type: "extend"; index: number }
  | { type: "step"; direction: 1 | -1; extend: boolean };

function clampIndex(index: number, entryCount: number): number {
  return clamp(index, 0, entryCount - 1);
}

function settled(range: BrushRange | null, next: BrushRange): BrushRange {
  return range !== null && range.anchor === next.anchor && range.focus === next.focus
    ? range
    : next;
}

export function brushReducer(
  range: BrushRange | null,
  action: BrushAction,
  entryCount: number,
): BrushRange | null {
  if (entryCount <= 0) {
    return null;
  }
  switch (action.type) {
    case "set": {
      const index = clampIndex(action.index, entryCount);
      return settled(range, { anchor: index, focus: index });
    }
    case "extend": {
      const focus = clampIndex(action.index, entryCount);
      if (range === null) {
        return { anchor: focus, focus };
      }
      return settled(range, { anchor: clampIndex(range.anchor, entryCount), focus });
    }
    case "step": {
      if (range === null) {
        return { anchor: 0, focus: 0 };
      }
      const focus = clampIndex(range.focus + action.direction, entryCount);
      return settled(
        range,
        action.extend
          ? { anchor: clampIndex(range.anchor, entryCount), focus }
          : { anchor: focus, focus },
      );
    }
  }
}

export type BrushBounds = { top: number; bottom: number };

export function brushBounds(range: BrushRange): BrushBounds {
  return {
    top: Math.min(range.anchor, range.focus),
    bottom: Math.max(range.anchor, range.focus),
  };
}

export function brushContains(range: BrushRange, index: number): boolean {
  const { top, bottom } = brushBounds(range);
  return index >= top && index <= bottom;
}

export function selectionFromBrush(
  entries: readonly LogEntry[],
  range: BrushRange,
): CommitSelection | null {
  const { top, bottom } = brushBounds(range);
  if (top < 0 || bottom >= entries.length) {
    return null;
  }
  const newest = entries[top];
  const oldest = entries[bottom];
  if (newest === undefined || oldest === undefined) {
    return null;
  }
  if (newest.kind === "uncommitted") {
    if (oldest.kind === "uncommitted") {
      return { kind: "uncommitted" };
    }
    return { kind: "commitRangeWithUncommitted", first: oldest.commit.sha };
  }
  if (oldest.kind === "uncommitted") {
    return null;
  }
  return { kind: "commitRange", first: oldest.commit.sha, last: newest.commit.sha };
}

function indexOfSha(entries: readonly LogEntry[], sha: CommitSha): number | null {
  const index = entries.findIndex((entry) => entry.kind === "commit" && entry.commit.sha === sha);
  return index === -1 ? null : index;
}

export function brushFromSelection(
  entries: readonly LogEntry[],
  selection: CommitSelection,
): BrushRange | null {
  switch (selection.kind) {
    case "uncommitted":
      return entries[0]?.kind === "uncommitted" ? { anchor: 0, focus: 0 } : null;
    case "commitRangeWithUncommitted": {
      if (entries[0]?.kind !== "uncommitted") {
        return null;
      }
      const first = indexOfSha(entries, selection.first);
      return first === null ? null : { anchor: 0, focus: first };
    }
    case "commitRange": {
      const newest = indexOfSha(entries, selection.last);
      const oldest = indexOfSha(entries, selection.first);
      if (newest === null || oldest === null || newest > oldest) {
        return null;
      }
      return { anchor: newest, focus: oldest };
    }
    default:
      return assertNever(selection);
  }
}

export function reviewFullBrush(entries: readonly LogEntry[]): BrushRange | null {
  return entries.length > 0 ? { anchor: 0, focus: entries.length - 1 } : null;
}

export function isFullBrush(entries: readonly LogEntry[], range: BrushRange): boolean {
  const { top, bottom } = brushBounds(range);
  return top === 0 && bottom === entries.length - 1;
}

export function reviewSubrangeExtent(
  entries: readonly LogEntry[],
  subrange: CommitSelection,
): { selected: number; total: number } | null {
  const range = brushFromSelection(entries, subrange);
  if (range === null) {
    return null;
  }
  const { top, bottom } = brushBounds(range);
  return { selected: bottom - top + 1, total: entries.length };
}

export function brushSummary(entries: readonly LogEntry[], range: BrushRange): string {
  const { top, bottom } = brushBounds(range);
  const selected = entries.slice(top, bottom + 1);
  const commitCount = selected.filter((entry) => entry.kind === "commit").length;
  const withUncommitted = selected.some((entry) => entry.kind === "uncommitted");
  if (commitCount === 0) {
    return withUncommitted ? "uncommitted changes" : "no selection";
  }
  const commits = countLabel(commitCount, "commit");
  return withUncommitted ? `${commits} + uncommitted` : commits;
}

function staleCommitLabel(selection: CommitSelection): string {
  switch (selection.kind) {
    case "uncommitted":
      return "Uncommitted changes";
    case "commitRangeWithUncommitted":
      return `Commits since ${abbreviate(selection.first)}`;
    case "commitRange":
      return selection.first === selection.last
        ? `Commit ${abbreviate(selection.first)}`
        : `Commits ${abbreviate(selection.first)} → ${abbreviate(selection.last)}`;
    default:
      return assertNever(selection);
  }
}

export function commitRangeLabel(entries: readonly LogEntry[], range: BrushRange): string {
  const { top, bottom } = brushBounds(range);
  if (top === bottom) {
    const entry = entries[top];
    return entry === undefined || entry.kind === "uncommitted"
      ? "Uncommitted changes"
      : entry.commit.subject;
  }
  return brushSummary(entries, range);
}

export function commitSelectionLabel(
  entries: readonly LogEntry[] | null,
  selection: CommitSelection,
): string {
  if (entries === null) {
    return staleCommitLabel(selection);
  }
  const range = brushFromSelection(entries, selection);
  return range === null ? staleCommitLabel(selection) : commitRangeLabel(entries, range);
}

export function logEntryKey(entry: LogEntry): CommitSha | "uncommitted" {
  return entry.kind === "uncommitted" ? "uncommitted" : entry.commit.sha;
}
