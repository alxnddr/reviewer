import type { ReviewLeftOut } from "../../../shared/review-left-out";
import { countLabel } from "../../../shared/plural";

// The words for the overview's line about a file another build of rvw wrote: what this build
// opened it without (`shared/review-left-out.ts`). Pure, so the sentence is a test rather than a
// screen someone has to look at; `OverviewScreen` draws it.

/** The line's list, in the order it is read: the field names, which are drawn as code because
 * they are the file's own words and the only way to say what is missing, then the counts, which
 * are plain words. Both empty never happens: an origin carries a record only when something was
 * left out. */
export type LeftOutList = { fields: string[]; counts: string[] };

/** The one sentence before the list, the same for every file. "rvw", not "Reviewer": the CLI
 * wrote the file, and the reader may well have two of them installed. */
export const LEFT_OUT_LEAD = "Written by another version of rvw. Not shown here:";

export function leftOutList(leftOut: ReviewLeftOut): LeftOutList {
  const counts: string[] = [];
  if (leftOut.moreFields > 0) {
    counts.push(countLabel(leftOut.moreFields, leftOut.fields.length > 0 ? "more field" : "field"));
  }
  if (leftOut.wholeFileRanges > 0) {
    counts.push(
      leftOut.wholeFileRanges === 1
        ? "1 range that covers a whole file"
        : `${leftOut.wholeFileRanges} ranges that cover a whole file`,
    );
  }
  return { fields: leftOut.fields, counts };
}
