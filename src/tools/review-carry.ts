import type { FileDiffMetadata } from "@pierre/diffs";
import type { AnchorSpan } from "../shared/review";
import { filesByAnchorPath, type PatchFile } from "../shared/diff/patch";
import { walkFileLines, walkHunkLines, type WalkedLine } from "../shared/diff/walk";

// An earlier review's findings, carried onto the code as it is now, with git's diff alone: pure
// and I/O-free, over diffs the CLI captures (`rvw carry`). Nothing here guesses at intent from
// content; a finding is carried by where its lines went.
//
// An additions-side finding names lines of the reviewed commit, so it is carried through the diff
// from that commit to the current head. Its lines are *unchanged* when no line of it was deleted
// and nothing was inserted between two of them, wherever they moved to (lines inserted or deleted
// above shift it; a rename moves it to the new path); *changed* when some were edited, deleted or
// had lines inserted among them, and then it is placed over what stands there now; *gone* when its
// file was deleted, or every line of it was deleted with nothing written in their place.
//
// A deletions-side finding names lines of the base that the change deleted, which no commit on top
// of the reviewed one edits: what can happen to it is that the change stops deleting them (a fix
// put the code back) or that the base moved under the range. So it is read off two range diffs,
// the review's own and the current one: *unchanged* when the current range deletes the very same
// lines with the same text, *gone* when it deletes none of them any more (or no longer touches the
// file at all), *changed* otherwise (some no longer deleted, or deleted with other text because the
// base moved). Its place is never moved: a base that moved is a re-examine,
// not a carry.

/** Why a finding no longer has lines to stand on. */
export type GoneReason =
  /** The file was deleted since the review. */
  | "fileDeleted"
  /** Every line was deleted since, and nothing was written in their place. */
  | "linesRemoved"
  /** A deletions-side finding whose lines the change no longer deletes. */
  | "noLongerDeleted"
  /** A deletions-side finding on a file the change no longer touches. */
  | "fileNotChanged";

export type Carried =
  /** Its lines are untouched; `to` is where they stand now, `moved` how far down (negative: up). */
  | { readonly status: "unchanged"; readonly to: AnchorSpan; readonly moved: number }
  /** Some of its lines were edited since; `to` spans what stands where they were. */
  | { readonly status: "changed"; readonly to: AnchorSpan }
  | { readonly status: "gone"; readonly why: GoneReason };

/** One run of a file's diff where old lines `[oldFrom, oldTo)` became new lines `[newFrom,
 * newTo)`. An insertion has `oldFrom === oldTo`: it stands before old line `oldFrom`. */
type ChangeRun = { oldFrom: number; oldTo: number; newFrom: number; newTo: number };

/** An additions-side finding at the reviewed commit, carried through `since`: the diff from that
 * commit to the current head. */
export function carryAdditions(anchor: AnchorSpan, since: readonly PatchFile[]): Carried {
  const file = fileOnceNamed(since, anchor.file);
  if (file === null) {
    return { status: "unchanged", to: anchor, moved: 0 };
  }
  if (file.status === "deleted") {
    return { status: "gone", why: "fileDeleted" };
  }
  const runs = changeRuns(file.fileDiff);
  const { startLine, endLine } = anchor;
  const touching = runs.filter((run) =>
    run.oldFrom === run.oldTo
      ? startLine < run.oldFrom && run.oldFrom <= endLine
      : run.oldFrom <= endLine && run.oldTo > startLine,
  );
  // Where the finding's lines stand now: each surviving line, shifted by every run above it, and
  // every line written in a run that touches it.
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  const include = (line: number): void => {
    first = Math.min(first, line);
    last = Math.max(last, line);
  };
  for (let line = startLine; line <= endLine; line += 1) {
    if (!touching.some((run) => run.oldFrom <= line && line < run.oldTo)) {
      include(line + shiftAt(runs, line));
    }
  }
  for (const run of touching) {
    if (run.newTo > run.newFrom) {
      include(run.newFrom);
      include(run.newTo - 1);
    }
  }
  if (first > last) {
    return { status: "gone", why: "linesRemoved" };
  }
  const to: AnchorSpan = { file: file.path, side: anchor.side, startLine: first, endLine: last };
  return touching.length === 0
    ? { status: "unchanged", to, moved: first - startLine }
    : { status: "changed", to };
}

/** A deletions-side finding, read off the review's own range diff and the current one. */
export function carryDeletions(
  anchor: AnchorSpan,
  earlierRange: readonly PatchFile[],
  currentRange: readonly PatchFile[],
): Carried {
  const current = filesByAnchorPath(currentRange).get(anchor.file);
  if (current === undefined) {
    return { status: "gone", why: "fileNotChanged" };
  }
  const earlier = filesByAnchorPath(earlierRange).get(anchor.file);
  const before =
    earlier === undefined ? new Map<number, BaseLine>() : baseLines(earlier.fileDiff, anchor);
  const now = baseLines(current.fileDiff, anchor);
  const same = (line: number): boolean => {
    const a = before.get(line);
    const b = now.get(line);
    return a !== undefined && b !== undefined && a.kind === b.kind && a.text === b.text;
  };
  const lines = Array.from(
    { length: anchor.endLine - anchor.startLine + 1 },
    (_, offset) => anchor.startLine + offset,
  );
  if (earlier !== undefined && lines.every((line) => same(line))) {
    return { status: "unchanged", to: anchor, moved: 0 };
  }
  const deleted = lines.filter((line) => before.get(line)?.kind === "deletion");
  if (deleted.length > 0 && deleted.every((line) => now.get(line)?.kind !== "deletion")) {
    return { status: "gone", why: "noLongerDeleted" };
  }
  return { status: "changed", to: anchor };
}

/** The file of `files` that was named `path` before the diff: renamed from it, or still at it.
 * A rename wins over a new file that took the name, because the finding's lines went with the
 * rename. */
function fileOnceNamed(files: readonly PatchFile[], path: string): PatchFile | null {
  return (
    files.find((file) => file.previousPath === path) ??
    files.find((file) => file.previousPath === null && file.path === path) ??
    null
  );
}

/** A file's change runs, in order, read off the shared walk (`walkHunkLines`) so a line here is
 * numbered as everywhere else. Each hunk's cursors start at its header and advance with the walk's
 * own numbers; a run opens at the first changed line after context and closes at the next context
 * line or the hunk's end. */
function changeRuns(file: FileDiffMetadata): ChangeRun[] {
  const runs: ChangeRun[] = [];
  for (const hunk of file.hunks) {
    const lines: WalkedLine[] = [];
    walkHunkLines(hunk, (line) => {
      lines.push(line);
    });
    let oldNext = hunk.deletionStart;
    let newNext = hunk.additionStart;
    let open: ChangeRun | null = null;
    for (const line of lines) {
      if (line.kind === "context") {
        if (open !== null) {
          runs.push(open);
          open = null;
        }
      } else {
        open ??= { oldFrom: oldNext, oldTo: oldNext, newFrom: newNext, newTo: newNext };
        if (line.kind === "deletion") {
          open.oldTo = line.lineNumber + 1;
        } else {
          open.newTo = line.lineNumber + 1;
        }
      }
      if (line.side === "deletions") {
        oldNext = line.lineNumber + 1;
      } else {
        newNext = line.lineNumber + 1;
      }
    }
    if (open !== null) {
      runs.push(open);
    }
  }
  return runs;
}

/** How far old line `line`, which no run deletes, moved: what every run wholly above it added
 * less what it deleted. */
function shiftAt(runs: readonly ChangeRun[], line: number): number {
  let shift = 0;
  for (const run of runs) {
    if (run.oldTo <= line) {
      shift += run.newTo - run.newFrom - (run.oldTo - run.oldFrom);
    }
  }
  return shift;
}

/** One base line as a range diff shows it: deleted by the change, or context beside a change. */
type BaseLine = { readonly kind: "deletion" | "context"; readonly text: string };

/** The base lines of `[startLine, endLine]` the diff shows, by number. */
function baseLines(file: FileDiffMetadata, anchor: AnchorSpan): Map<number, BaseLine> {
  const lines = new Map<number, BaseLine>();
  walkFileLines(file, (line) => {
    if (line.side !== "deletions" || line.kind === "addition") {
      return true;
    }
    if (line.lineNumber > anchor.endLine) {
      return false;
    }
    if (line.lineNumber >= anchor.startLine) {
      const text = (file.deletionLines[line.index] ?? "").replace(/\r?\n$/u, "");
      lines.set(line.lineNumber, { kind: line.kind, text });
    }
    return true;
  });
  return lines;
}
