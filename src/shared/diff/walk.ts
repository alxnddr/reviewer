import type { FileDiffMetadata, Hunk } from "@pierre/diffs";
import { assertNever } from "../assert";
import type { ReviewSide } from "../review";

export type WalkedLine = {
  side: ReviewSide;
  kind: "context" | "addition" | "deletion";
  lineNumber: number;
  index: number;
};

export type WalkVisitor = (line: WalkedLine) => boolean | void;

export function walkFileLines(file: FileDiffMetadata, visit: WalkVisitor): void {
  for (const hunk of file.hunks) {
    if (!walkHunkLines(hunk, visit)) {
      return;
    }
  }
}

export function walkHunkLines(hunk: Hunk, visit: WalkVisitor): boolean {
  let additionLine = hunk.additionStart;
  let deletionLine = hunk.deletionStart;
  const emitRun = (
    side: ReviewSide,
    kind: WalkedLine["kind"],
    from: number,
    index: number,
    count: number,
  ): boolean => {
    for (let offset = 0; offset < count; offset += 1) {
      if (visit({ side, kind, lineNumber: from + offset, index: index + offset }) === false) {
        return false;
      }
    }
    return true;
  };
  for (const block of hunk.hunkContent) {
    if (block.type === "context") {
      if (!emitRun("deletions", "context", deletionLine, block.deletionLineIndex, block.lines)) {
        return false;
      }
      if (!emitRun("additions", "context", additionLine, block.additionLineIndex, block.lines)) {
        return false;
      }
      additionLine += block.lines;
      deletionLine += block.lines;
    } else if (block.type === "change") {
      const { deletions, additions } = block;
      if (!emitRun("deletions", "deletion", deletionLine, block.deletionLineIndex, deletions)) {
        return false;
      }
      deletionLine += deletions;
      if (!emitRun("additions", "addition", additionLine, block.additionLineIndex, additions)) {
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

export function hunkSpan(hunk: HunkGeometry, side: ReviewSide): { start: number; end: number } {
  const start = side === "additions" ? hunk.additionStart : hunk.deletionStart;
  const count = side === "additions" ? hunk.additionCount : hunk.deletionCount;
  return { start, end: start + count - 1 };
}
