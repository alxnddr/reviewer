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

// The cheap readings of a range's diff that `rvw diff` prints beside the patch itself: the
// patch cut down to named files (`--file`), the patch with line numbers in a gutter
// (`--numbered`), the same cut to the rows around one place (`--numbered --at`), and one line per
// file (`--stat`). Pure: each takes the captured patch, or its
// parse, and returns text or data, so the command owns the stream and the exit code.
//
// They exist because the forms that came before were expensive in the one currency an agent
// pays: `--lines` puts every line of the diff in a JSON object with four keys, about twice the
// bytes of the patch, to tell the author the numbers a place is written in. The gutter says the
// same numbers for the cost of a few columns per line. Every number here comes from the shared
// walk, through `hunkLines` (`tools/review-coverage.ts`) — the reading `--lines` prints and
// coverage scores — so `--numbered` and `--lines` cannot disagree about a line.

/** One file's part of a patch: its parse, and the exact bytes git wrote for it. */
export type PatchSection = { readonly file: PatchFile; readonly text: string };

/** Every line that opens a file's section. A hunk line always starts with its `+`, `-`, space or
 * `\`, so a line that starts `diff --git ` is never inside a hunk. */
const FILE_BREAK = /^diff --git /gmu;

/** The patch cut at each file's `diff --git` line, each part parsed on its own so it carries the
 * path the parse gives it — the same `parsePatch` the gate reads, never a second reading of the
 * header. A part that does not parse to exactly one file (nothing git writes) names no file and
 * is dropped, so it can never be selected under the wrong name. */
export function patchSections(patch: string): PatchSection[] {
  const starts = [...patch.matchAll(FILE_BREAK)].map((match) => match.index);
  return starts.flatMap((start, at) => {
    const text = patch.slice(start, starts[at + 1] ?? patch.length);
    const files = parsePatch(text, ANALYSIS_CACHE_KEY);
    const file = files[0];
    return files.length === 1 && file !== undefined ? [{ file, text }] : [];
  });
}

/** The patch limited to the named files (`--file`), or every path that named nothing. */
export type PatchSelection =
  | { readonly ok: true; readonly patch: string }
  | { readonly ok: false; readonly missing: readonly string[] };

/** The sections of `patch` whose file a path names, in the patch's own order, joined back into a
 * patch every other reading takes unchanged. A path names a file the way a place does: its path
 * in the change, or, for a renamed file, the path it had before. With no paths the patch is
 * returned as it came, byte for byte, without being cut. A path that names no file is refused
 * rather than skipped: a typo would otherwise read as a file with no changes. */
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

/** One changed file in one line's worth of data (`rvw diff --stat --json`): the changed lines on
 * each side, counted from the same sets coverage scores, and how many hunks the file has. */
type StatCounts = {
  readonly file: string;
  readonly previousPath: string | null;
  readonly status: FileChangeStatus;
  readonly added: number;
  readonly removed: number;
  readonly hunks: number;
};

/** A file's stat, with whether a layer range can hold any of its lines — the reason when not,
 * in the same codes `rvw diff --json` and `rvw check --coverage --json` use. */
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

/** `rvw diff --stat` as display lines: one per file, then the totals.
 *
 *     M  +12  -3  2 hunks  src/a.ts
 *     R   +1  -1  1 hunk   src/b.ts (from src/old.ts)
 *     A   +0  -0  0 hunks  logo.png (not coverable: binary)
 *     3 files  +13 -4  3 hunks  1 not coverable
 *
 * The counts are right-aligned so a long list scans down its columns. */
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

/** git's own letters, so the column reads like `git diff --name-status`. */
const STATUS_LETTER: Record<FileChangeStatus, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
};

function hunkCount(count: number): string {
  return `${count} hunk${count === 1 ? "" : "s"}`;
}

/** What follows a file's path on its stat line: where a rename came from, and why a file no
 * range can hold is not coverable. */
function statNote(stat: FileStat): string {
  const from = stat.previousPath === null ? "" : `from ${stat.previousPath}`;
  const coverable = stat.coverable ? "" : `not coverable: ${describeReason(stat.reason)}`;
  const notes = [from, coverable].filter((note) => note !== "");
  return notes.length === 0 ? "" : ` (${notes.join(", ")})`;
}

/** `rvw diff --numbered` as display lines: each file under a `file` line naming it as a place
 * does, each hunk under an `@@` line giving its extent per side, and each hunk line behind a
 * gutter of its old and new line numbers.
 *
 *     file src/a.ts (modified)
 *     @@ old 9-11 new 9-12 @@ function retry()
 *      9  9  const a = 1;
 *     10    -const b = 2;
 *        10 +const b = 3;
 *        11 +const c = 4;
 *     11 12  return a;
 *
 * The gutter is two right-aligned columns, old then new, as wide as the file's largest line
 * number, blank on the side a line is not on; after one space comes the line as the patch wrote
 * it, its `+`, `-` or space first. So a new-side number is the one written `path:10`, an old-side
 * one `path:10@deletions`, and a context line has both. The `@@` extent is the span an anchor
 * inside the hunk may name, context lines included; a side the hunk has no lines on is left out.
 *
 * Every number comes from `hunkLines`, the walk `--lines` prints. The patch's `diff --git`,
 * `index`, `---` and `+++` lines become the one `file` line, and its `\ No newline at end of
 * file` markers are left out: they name no line an anchor can take. */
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

/** How many lines on each side of a place `numberedLinesAt` keeps: enough to read the code around
 * an anchor and see where the next change starts, far less than a whole file's hunks. */
export const AT_CONTEXT_LINES = 8;

/** `numberedLines` cut to one place: the file's header, and from each hunk the rows within
 * `AT_CONTEXT_LINES` of the place's lines on its side, under the hunk's header. A row with no
 * number on that side (a deletion, read on the new side) sits where the row before it does.
 * `noFile` when the diff has no file at `place.file`; `noRows` when no row of it is that near —
 * lines past the file's end, or far from every hunk — with the spans the file's hunks hold on that
 * side, so the refusal can say where the diff is instead of printing a header over nothing. */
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

/** What `numberedLinesAt` found at a place. */
export type NumberedAt =
  | { readonly kind: "lines"; readonly lines: string[] }
  | { readonly kind: "noFile" }
  /** No row within reach; `spans` are the file's hunks on the place's side, as `12-30`. */
  | { readonly kind: "noRows"; readonly spans: string[] };

/** `file src/a.ts (modified)`, with where a rename came from, and for a file with no lines to
 * number, why — the same words `rvw check --coverage` uses. */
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

/** A span as a place writes its lines: `12`, or `12-30`. */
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
