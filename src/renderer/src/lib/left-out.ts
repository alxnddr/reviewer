import type { ReviewDigest } from "../../../shared/review";
import type { ReviewLeftOut } from "../../../shared/review-left-out";
import { countLabel } from "../../../shared/plural";

export type LeftOutList = { fields: string[]; files: string[]; counts: string[] };

export const LEFT_OUT_LEAD = "Written by another version of rvw. Not shown here:";

export type LeftOutPlace = "summary" | "rail";

export function leftOutAt(
  place: LeftOutPlace,
  leftOut: ReviewLeftOut | null,
  hasOverview: boolean,
): ReviewLeftOut | null {
  return place === homeOf(hasOverview) ? leftOut : null;
}

function homeOf(hasOverview: boolean): LeftOutPlace {
  return hasOverview ? "summary" : "rail";
}

export const EDITED_SINCE_LINE =
  "Edited since rvw wrote it: its files are not the ones rvw checked.";

export function editedSinceAt(
  place: LeftOutPlace,
  digest: ReviewDigest | null,
  hasOverview: boolean,
): boolean {
  return digest === "differs" && place === homeOf(hasOverview);
}

export function leftOutList(leftOut: ReviewLeftOut): LeftOutList {
  const counts: string[] = [];
  if (leftOut.moreFields > 0) {
    counts.push(countLabel(leftOut.moreFields, leftOut.fields.length > 0 ? "more field" : "field"));
  }
  const moreFiles = leftOut.moreFiles ?? 0;
  const files = leftOut.files ?? [];
  if (moreFiles > 0) {
    counts.push(countLabel(moreFiles, files.length > 0 ? "more file" : "file"));
  }
  if (leftOut.wholeFileRanges > 0) {
    counts.push(
      leftOut.wholeFileRanges === 1
        ? "1 range that covers a whole file"
        : `${leftOut.wholeFileRanges} ranges that cover a whole file`,
    );
  }
  return { fields: leftOut.fields, files, counts };
}
