import type { Place } from "../src/shared/markdown";
import {
  ANALYSIS_CACHE_KEY,
  filesByAnchorPath,
  parsePatch,
  type FileChangeStatus,
  type PatchFile,
} from "../src/shared/diff/patch";
import { assertNever } from "../src/shared/assert";
import {
  changedLines,
  hunkLines,
  nonCoverableReason,
  type HunkLine,
  type HunkLines,
  type NonCoverableReason,
} from "../src/tools/review-coverage";
import { describeReason } from "./coverage-report";

export type PatchSection = { readonly file: PatchFile; readonly text: string };

const FILE_BREAK = /^diff --git /gmu;

export function patchSections(patch: string): PatchSection[] {
  const starts = [...patch.matchAll(FILE_BREAK)].map((match) => match.index);
  return starts.flatMap((start, at) => {
    const text = patch.slice(start, starts[at + 1] ?? patch.length);
    const files = parsePatch(text, ANALYSIS_CACHE_KEY);
    const file = files[0];
    return files.length === 1 && file !== undefined ? [{ file, text }] : [];
  });
}

export type PatchSelection =
  | { readonly ok: true; readonly patch: string }
  | { readonly ok: false; readonly missing: readonly string[] };

export function selectFiles(patch: string, paths: readonly string[]): PatchSelection {
  if (paths.length === 0) {
    return { ok: true, patch };
  }
  const sections = patchSections(patch);
  const names = (section: PatchSection, path: string): boolean =>
    section.file.path === path || section.file.previousPath === path;
  const missing = paths.filter((path) => !sections.some((section) => names(section, path)));
  if (missing.length > 0) {
    return { ok: false, missing };
  }
  const chosen = sections.filter((section) => paths.some((path) => names(section, path)));
  return { ok: true, patch: chosen.map((section) => section.text).join("") };
}

type StatCounts = {
  readonly file: string;
  readonly previousPath: string | null;
  readonly status: FileChangeStatus;
  readonly added: number;
  readonly removed: number;
  readonly hunks: number;
};

export type FileStat =
  | (StatCounts & { readonly coverable: true })
  | (StatCounts & { readonly coverable: false; readonly reason: NonCoverableReason });

export function fileStats(patch: string): FileStat[] {
  return parsePatch(patch, ANALYSIS_CACHE_KEY).map((file) => {
    const changed = changedLines(file);
    const counts: StatCounts = {
      file: file.path,
      previousPath: file.previousPath,
      status: file.status,
      added: changed.additions.size,
      removed: changed.deletions.size,
      hunks: file.fileDiff.hunks.length,
    };
    const reason = nonCoverableReason(file, changed);
    return reason === null
      ? { ...counts, coverable: true }
      : { ...counts, coverable: false, reason };
  });
}

export function statLines(stats: readonly FileStat[]): string[] {
  const added = stats.map((stat) => `+${stat.added}`);
  const removed = stats.map((stat) => `-${stat.removed}`);
  const hunks = stats.map((stat) => hunkCount(stat.hunks));
  const width = (column: readonly string[]): number =>
    Math.max(0, ...column.map((cell) => cell.length));
  const lines = stats.map((stat, at) =>
    [
      STATUS_LETTER[stat.status],
      (added[at] ?? "").padStart(width(added)),
      (removed[at] ?? "").padStart(width(removed)),
      (hunks[at] ?? "").padEnd(width(hunks)),
      `${stat.file}${statNote(stat)}`,
    ].join("  "),
  );
  const sum = (count: (stat: FileStat) => number): number =>
    stats.reduce((total, stat) => total + count(stat), 0);
  const notCoverable = stats.filter((stat) => !stat.coverable).length;
  const totals = [
    `${stats.length} file${stats.length === 1 ? "" : "s"}`,
    `+${sum((stat) => stat.added)} -${sum((stat) => stat.removed)}`,
    hunkCount(sum((stat) => stat.hunks)),
    ...(notCoverable > 0 ? [`${notCoverable} not coverable`] : []),
  ];
  return [...lines, totals.join("  ")];
}

const STATUS_LETTER: Record<FileChangeStatus, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
};

function hunkCount(count: number): string {
  return `${count} hunk${count === 1 ? "" : "s"}`;
}

function statNote(stat: FileStat): string {
  const from = stat.previousPath === null ? "" : `from ${stat.previousPath}`;
  const coverable = stat.coverable ? "" : `not coverable: ${describeReason(stat.reason)}`;
  const notes = [from, coverable].filter((note) => note !== "");
  return notes.length === 0 ? "" : ` (${notes.join(", ")})`;
}

export function numberedLines(patch: string): string[] {
  const lines: string[] = [];
  for (const file of parsePatch(patch, ANALYSIS_CACHE_KEY)) {
    if (lines.length > 0) {
      lines.push("");
    }
    lines.push(fileHeader(file));
    const width = String(largestLineNumber(file)).length;
    const hunks = file.fileDiff.hunks;
    hunkLines(file).forEach((hunk, at) => {
      lines.push(hunkHeader(hunk, hunks[at]?.hunkContext));
      for (const line of hunk.lines) {
        lines.push(numberedLine(line, width));
      }
    });
  }
  return lines;
}

export const AT_CONTEXT_LINES = 8;

export function numberedLinesAt(patch: string, place: Place): NumberedAt {
  const file = filesByAnchorPath(parsePatch(patch, ANALYSIS_CACHE_KEY)).get(place.file);
  if (file === undefined) {
    return { kind: "noFile" };
  }
  const side = place.span.side === "additions" ? "new" : "old";
  const from = place.span.startLine - AT_CONTEXT_LINES;
  const to = place.span.endLine + AT_CONTEXT_LINES;
  const width = String(largestLineNumber(file)).length;
  const lines = [fileHeader(file)];
  const hunks = file.fileDiff.hunks;
  const spans: string[] = [];
  hunkLines(file).forEach((hunk, at) => {
    const span = side === "new" ? hunk.additions : hunk.deletions;
    if (span !== null) {
      spans.push(spanText(span));
    }
    let position = span?.startLine ?? 0;
    const kept = hunk.lines.filter((line) => {
      position = line[side] ?? position;
      return position >= from && position <= to;
    });
    if (kept.length > 0) {
      lines.push(
        hunkHeader(hunk, hunks[at]?.hunkContext),
        ...kept.map((line) => numberedLine(line, width)),
      );
    }
  });
  return lines.length > 1 ? { kind: "lines", lines } : { kind: "noRows", spans };
}

export type NumberedAt =
  | { readonly kind: "lines"; readonly lines: string[] }
  | { readonly kind: "noFile" }
  | { readonly kind: "noRows"; readonly spans: string[] };

function fileHeader(file: PatchFile): string {
  const status =
    file.previousPath === null ? file.status : `${file.status} from ${file.previousPath}`;
  const reason = nonCoverableReason(file, changedLines(file));
  const note = reason === null ? "" : `, not coverable: ${describeReason(reason)}`;
  return `file ${file.path} (${status})${note}`;
}

function largestLineNumber(file: PatchFile): number {
  return Math.max(
    0,
    ...file.fileDiff.hunks.map((hunk) =>
      Math.max(
        hunk.additionStart + hunk.additionCount - 1,
        hunk.deletionStart + hunk.deletionCount - 1,
      ),
    ),
  );
}

function hunkHeader(hunk: HunkLines, context: string | undefined): string {
  const sides = [
    hunk.deletions === null ? null : `old ${spanText(hunk.deletions)}`,
    hunk.additions === null ? null : `new ${spanText(hunk.additions)}`,
  ].filter((side) => side !== null);
  const tail = context === undefined || context === "" ? "" : ` ${context}`;
  return `@@ ${sides.join(" ")} @@${tail}`;
}

function spanText(span: { readonly startLine: number; readonly endLine: number }): string {
  return span.startLine === span.endLine
    ? `${span.startLine}`
    : `${span.startLine}-${span.endLine}`;
}

function numberedLine(line: HunkLine, width: number): string {
  const column = (value: number | null): string =>
    value === null ? " ".repeat(width) : String(value).padStart(width);
  return `${column(line.old)} ${column(line.new)} ${marker(line.kind)}${line.text}`;
}

function marker(kind: HunkLine["kind"]): string {
  switch (kind) {
    case "context":
      return " ";
    case "addition":
      return "+";
    case "deletion":
      return "-";
    default:
      return assertNever(kind);
  }
}
