import type { FileDiffMetadata, Hunk } from "@pierre/diffs";
import { assertNever } from "../assert";
import type { LineSpan, ReviewSide } from "../review";

export type WalkedLine = {
  side: ReviewSide;
  kind: "context" | "addition" | "deletion";
  lineNumber: number;
  index: number;
};

type WalkVisitor = (line: WalkedLine) => boolean | void;

export function walkFileLines(file: FileDiffMetadata, visit: WalkVisitor): void {
  for (const hunk of file.hunks) {
    if (!walkHunkLines(hunk, visit)) {
      return;
    }
  }
}

function emitRun(visit: WalkVisitor, first: WalkedLine, count: number): boolean {
  for (let offset = 0; offset < count; offset += 1) {
    const line = { ...first, lineNumber: first.lineNumber + offset, index: first.index + offset };
    if (visit(line) === false) {
      return false;
    }
  }
  return true;
}

export function walkHunkLines(hunk: Hunk, visit: WalkVisitor): boolean {
  let additionLine = hunk.additionStart;
  let deletionLine = hunk.deletionStart;
  for (const block of hunk.hunkContent) {
    if (block.type === "context") {
      const deleted = { side: "deletions", kind: "context", lineNumber: deletionLine } as const;
      const added = { side: "additions", kind: "context", lineNumber: additionLine } as const;
      if (
        !emitRun(visit, { ...deleted, index: block.deletionLineIndex }, block.lines) ||
        !emitRun(visit, { ...added, index: block.additionLineIndex }, block.lines)
      ) {
        return false;
      }
      additionLine += block.lines;
      deletionLine += block.lines;
    } else if (block.type === "change") {
      const { deletions, additions } = block;
      const deleted = { side: "deletions", kind: "deletion", lineNumber: deletionLine } as const;
      if (!emitRun(visit, { ...deleted, index: block.deletionLineIndex }, deletions)) {
        return false;
      }
      deletionLine += deletions;
      const added = { side: "additions", kind: "addition", lineNumber: additionLine } as const;
      if (!emitRun(visit, { ...added, index: block.additionLineIndex }, additions)) {
        return false;
      }
      additionLine += additions;
    } else {
      assertNever(block);
    }
  }
  return true;
}

export type HunkGeometry = Pick<
  Hunk,
  "additionStart" | "additionCount" | "deletionStart" | "deletionCount"
>;

type HunkSpan = { start: number; end: number };

export function hunkSpan(hunk: HunkGeometry, side: ReviewSide): HunkSpan {
  const start = side === "additions" ? hunk.additionStart : hunk.deletionStart;
  const count = side === "additions" ? hunk.additionCount : hunk.deletionCount;
  return { start, end: start + count - 1 };
}

export function hunkSideSpan(hunk: HunkGeometry, side: ReviewSide): LineSpan | null {
  const span = hunkSpan(hunk, side);
  return span.end >= span.start ? { startLine: span.start, endLine: span.end } : null;
}
