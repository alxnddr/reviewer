import type { FileDiffMetadata } from "@pierre/diffs";
import type { AnchorSpan } from "../shared/review";
import { filesByAnchorPath, type PatchFile } from "../shared/diff/patch";
import { walkFileLines, walkHunkLines, type WalkedLine } from "../shared/diff/walk";

export type GoneReason = "fileDeleted" | "linesRemoved" | "noLongerDeleted" | "fileNotChanged";

export type Carried =
  | { readonly status: "unchanged"; readonly to: AnchorSpan; readonly moved: number }
  | { readonly status: "changed"; readonly to: AnchorSpan }
  | { readonly status: "gone"; readonly why: GoneReason };

// An insertion has oldFrom === oldTo: it stands before old line oldFrom.
type ChangeRun = { oldFrom: number; oldTo: number; newFrom: number; newTo: number };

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

function fileOnceNamed(files: readonly PatchFile[], path: string): PatchFile | null {
  return (
    // A rename wins over a new file that took the name: the finding's lines went with the rename.
    files.find((file) => file.previousPath === path) ??
    files.find((file) => file.previousPath === null && file.path === path) ??
    null
  );
}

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

function shiftAt(runs: readonly ChangeRun[], line: number): number {
  let shift = 0;
  for (const run of runs) {
    if (run.oldTo <= line) {
      shift += run.newTo - run.newFrom - (run.oldTo - run.oldFrom);
    }
  }
  return shift;
}

type BaseLine = { readonly kind: "deletion" | "context"; readonly text: string };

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
