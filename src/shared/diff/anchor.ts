import type { FileDiffMetadata } from "@pierre/diffs";
import type { ReviewAnchor } from "../review";
import { hunkSpan, type HunkGeometry } from "./walk";

export type AnchorDiff = { kind: "frozen" } | { kind: "derived"; file: FileDiffMetadata | null };

export type AnchorResolution =
  | { status: "placed"; line: number }
  | { status: "outdated"; anchor: ReviewAnchor };

function coversRange(file: FileDiffMetadata, anchor: ReviewAnchor): boolean {
  return hunksCoverRange(file.hunks, anchor);
}

export function hunksCoverRange(hunks: readonly HunkGeometry[], anchor: ReviewAnchor): boolean {
  return hunks.some((hunk) => {
    const span = hunkSpan(hunk, anchor.side);
    return span.start <= anchor.startLine && anchor.endLine <= span.end;
  });
}

export function resolveAnchor(anchor: ReviewAnchor, diff: AnchorDiff): AnchorResolution {
  if (diff.kind === "frozen") {
    return { status: "placed", line: anchor.startLine };
  }
  if (diff.file === null) {
    return { status: "outdated", anchor };
  }
  return coversRange(diff.file, anchor)
    ? { status: "placed", line: anchor.startLine }
    : { status: "outdated", anchor };
}
