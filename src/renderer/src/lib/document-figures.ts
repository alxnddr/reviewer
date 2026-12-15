import { EXTENSION_TO_FILE_FORMAT, type SupportedLanguages } from "@pierre/diffs";
import { filesByAnchorPath, type PatchFile } from "../../../shared/diff/patch";
import { fnv1a } from "../../../shared/fingerprint";
import type { ReferenceSpan } from "../../../shared/markdown";
import { fileLines, headFileOf } from "../../../shared/head-file";
import type { CompareMode } from "../../../shared/document-components";
import type { ReviewAnchor } from "../../../shared/review";
import {
  compareColumns,
  compareFigure,
  diffSlice,
  headExcerpt,
  hunkLines,
  type CompareColumns,
  type CompareFigure,
  type CompareSide,
  type DiffSlice,
  type HeadExcerpt,
} from "./diff/slice";
import type { HeadSource, HeadText } from "./head-files";
import type { DiffState } from "./load-state";

export type FigureFiles =
  | { phase: "loading" }
  | { phase: "loaded"; files: readonly PatchFile[]; whole: boolean }
  | { phase: "unavailable" };

export function figureFiles(diff: DiffState | null, narrowed: boolean): FigureFiles {
  if (diff === null) {
    return { phase: "loading" };
  }
  switch (diff.phase) {
    case "idle":
    case "loading":
      return { phase: "loading" };
    case "loaded":
      return { phase: "loaded", files: diff.files, whole: !narrowed };
    case "empty":
      return { phase: "loaded", files: [], whole: !narrowed };
    case "unreadable":
    case "failed":
      return { phase: "unavailable" };
  }
}

export function outsideDiffPaths(figures: FigureFiles): ReadonlySet<string> | null {
  return figures.phase === "loaded" && figures.whole
    ? new Set(figures.files.map((file) => file.path))
    : null;
}

// An ungated range can be as long as a safe integer; cap what a figure reserves.
export const MAX_RESERVED_ROWS = 500;

function reservedRows(span: ReferenceSpan): number {
  return Math.min(span.endLine - span.startLine + 1, MAX_RESERVED_ROWS);
}

export function planAnchorSlice(figures: FigureFiles, anchor: ReviewAnchor): SlicePlan {
  const path =
    figures.phase === "loaded"
      ? (filesByAnchorPath(figures.files).get(anchor.file)?.path ?? anchor.file)
      : anchor.file;
  return planSlice(figures, path, {
    side: anchor.side,
    startLine: anchor.startLine,
    endLine: anchor.endLine,
  });
}

export type SlicePlan =
  | { kind: "loading"; rows: number }
  | { kind: "drawn"; slice: DiffSlice }
  | { kind: "missing" }
  | { kind: "unavailable" };

export function planSlice(figures: FigureFiles, path: string, span: ReferenceSpan): SlicePlan {
  switch (figures.phase) {
    case "loading":
      return { kind: "loading", rows: reservedRows(span) };
    case "unavailable":
      return { kind: "unavailable" };
    case "loaded": {
      // A narrowed diff's hunks are numbered against the subrange, not the range the gate placed against.
      if (!figures.whole) {
        return { kind: "unavailable" };
      }
      const file = figures.files.find((candidate) => candidate.path === path);
      const slice = file === undefined ? null : diffSlice(file, span);
      return slice === null ? { kind: "missing" } : { kind: "drawn", slice };
    }
  }
}

type ExcerptPlan =
  | { kind: "loading"; rows: number }
  | { kind: "drawn"; excerpt: HeadExcerpt; total: number | null }
  | { kind: "absent" }
  | { kind: "binary" }
  | { kind: "beyond"; lines: number }
  | { kind: "unavailable"; why: "noCheckout" | "unread" };

export const WHOLE_FILE_EXCERPT_LINES = 200;

export function planExcerpt(
  source: HeadSource | null,
  text: HeadText,
  path: string,
  span: ReferenceSpan | null,
): ExcerptPlan {
  if (source === null) {
    return { kind: "unavailable", why: "noCheckout" };
  }
  switch (text.kind) {
    case "loading":
      return {
        kind: "loading",
        rows: span === null ? WHOLE_FILE_EXCERPT_LINES : reservedRows(span),
      };
    case "failed":
      return { kind: "unavailable", why: "unread" };
    case "absent":
      return { kind: "absent" };
    case "present": {
      const file = headFileOf(text.text);
      if (file.kind === "binary") {
        return { kind: "binary" };
      }
      const range: ReferenceSpan = span ?? {
        side: "additions",
        startLine: 1,
        endLine: Math.min(file.lines, WHOLE_FILE_EXCERPT_LINES),
      };
      const excerpt =
        range.endLine < range.startLine ? null : headExcerpt(source, path, text.text, range);
      if (excerpt === null) {
        return { kind: "beyond", lines: file.lines };
      }
      return {
        kind: "drawn",
        excerpt,
        total: span === null && file.lines > range.endLine ? file.lines : null,
      };
    }
  }
}

type CompareSource =
  | { kind: "diff"; lines: string[] }
  | { kind: "head" }
  | { kind: "missing" }
  | { kind: "loading" }
  | { kind: "unavailable" };

export function compareSource(
  figures: FigureFiles,
  path: string,
  span: ReferenceSpan,
): CompareSource {
  switch (figures.phase) {
    case "loading":
      return { kind: "loading" };
    case "unavailable":
      return span.side === "additions" ? { kind: "head" } : { kind: "unavailable" };
    case "loaded": {
      if (!figures.whole) {
        return span.side === "additions" ? { kind: "head" } : { kind: "unavailable" };
      }
      const file = figures.files.find((candidate) => candidate.path === path);
      const lines = file === undefined ? null : hunkLines(file, span);
      if (lines !== null) {
        return { kind: "diff", lines };
      }
      return span.side === "additions" ? { kind: "head" } : { kind: "missing" };
    }
  }
}

type CompareSideText =
  | { kind: "lines"; side: CompareSide }
  | { kind: "loading"; rows: number }
  | { kind: "missing" }
  | { kind: "unavailable"; why: "noCheckout" | "unread" | "noDiff" };

export function compareSideText(
  source: CompareSource,
  head: HeadSource | null,
  text: HeadText,
  { path, span }: { path: string; span: ReferenceSpan },
): CompareSideText {
  const rows = reservedRows(span);
  switch (source.kind) {
    case "diff":
      return { kind: "lines", side: { path, startLine: span.startLine, lines: source.lines } };
    case "loading":
      return { kind: "loading", rows };
    case "missing":
      return { kind: "missing" };
    case "unavailable":
      return { kind: "unavailable", why: "noDiff" };
    case "head":
      break;
  }
  if (head === null) {
    return { kind: "unavailable", why: "noCheckout" };
  }
  switch (text.kind) {
    case "loading":
      return { kind: "loading", rows };
    case "failed":
      return { kind: "unavailable", why: "unread" };
    case "absent":
      return { kind: "missing" };
    case "present": {
      if (headFileOf(text.text).kind === "binary") {
        return { kind: "missing" };
      }
      const all = fileLines(text.text);
      if (span.startLine > all.length) {
        return { kind: "missing" };
      }
      const lines = all.slice(span.startLine - 1, Math.min(span.endLine, all.length));
      return { kind: "lines", side: { path, startLine: span.startLine, lines } };
    }
  }
}

type ComparePlan =
  | { kind: "loading"; rows: number }
  | { kind: "drawn"; figure: CompareFigure }
  | { kind: "columns"; columns: CompareColumns }
  | { kind: "missing" }
  | { kind: "unavailable"; why: "noCheckout" | "unread" | "noDiff" };

export function planCompare(
  left: CompareSideText,
  right: CompareSideText,
  mode: CompareMode,
): ComparePlan {
  for (const side of [left, right]) {
    if (side.kind === "missing") {
      return { kind: "missing" };
    }
  }
  for (const side of [left, right]) {
    if (side.kind === "unavailable") {
      return { kind: "unavailable", why: side.why };
    }
  }
  if (left.kind === "lines" && right.kind === "lines") {
    switch (mode) {
      case "diff": {
        const figure = compareFigure(left.side, right.side);
        return figure === null ? { kind: "missing" } : { kind: "drawn", figure };
      }
      case "side": {
        const columns = compareColumns(left.side, right.side);
        return columns === null ? { kind: "missing" } : { kind: "columns", columns };
      }
    }
  }
  const length = (side: CompareSideText): number => {
    switch (side.kind) {
      case "lines":
        return side.side.lines.length;
      case "loading":
        return side.rows;
      case "missing":
      case "unavailable":
        return 0;
    }
  };
  return { kind: "loading", rows: Math.max(length(left), length(right)) };
}

export function lineMarker(span: ReferenceSpan): string {
  return span.startLine === span.endLine
    ? `:${span.startLine}`
    : `:${span.startLine}-${span.endLine}`;
}

const LANGUAGES = new Set<string>(
  Object.values(EXTENSION_TO_FILE_FORMAT).filter((value) => value !== undefined),
);

export function fenceLanguage(info: string | null): SupportedLanguages | null {
  const name = info?.trim().toLowerCase() ?? "";
  if (name === "" || name === "text" || name === "plaintext") {
    return null;
  }
  const byExtension = EXTENSION_TO_FILE_FORMAT[name];
  if (byExtension !== undefined && byExtension !== "text") {
    return byExtension;
  }
  // The set's members are the map's own values.
  return LANGUAGES.has(name) ? (name as SupportedLanguages) : null;
}

export function fenceContents(text: string): string {
  return text.replace(/\r?\n$/u, "");
}

export function fenceRows(text: string): number {
  return fenceContents(text).split("\n").length;
}

export function fenceCacheKey(language: SupportedLanguages, text: string): string {
  return `fence:${language}:${text.length}:${fnv1a(text).toString(36)}`;
}

// Pierre's --diffs-gap-fallback (8px) above and below the code.
export const FIGURE_PADDING_PX = 16;

export function reservedHeight(rows: number, lineHeight: number, padding: number): number {
  return rows * lineHeight + padding;
}
