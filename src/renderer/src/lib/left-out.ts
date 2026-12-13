import type { ReviewDigest } from "../../../shared/review";
import type { ReviewLeftOut } from "../../../shared/review-left-out";
import { countLabel } from "../../../shared/plural";

// The line about a file another build of rvw wrote: what this build opened it without
// (`shared/review-left-out.ts`), in words, and where it is drawn. Pure, so the sentence and the
// place are tests rather than a screen someone has to look at; `LeftOutLine` lays it out.
//
// Where. The reader has to meet the line on opening the review, because a drop nobody is told
// about is the failure the tolerant read exists to avoid. A review with an overview opens on its
// Summary page, so the line is there, under the change's facts. Not on the Guide as well: one
// place per review, and the Guide is a page the reader may never open. A review without an
// overview opens on the diff, and that includes a file whose overview this build left out whole
// (the guided build's bare title), which is the case where the line matters most. There the line
// takes the head of the rail, the slot the pages' own rows hold for a review that has an
// overview: it says what is missing where the missing thing would have been, the rail is beside the diff the review opens on, and it costs the diff
// no height. Rejected: an overview made up for the review (a body in the agent's name it never
// wrote, and a review that now opens on a document, with the doc trip and `o` to answer for); a
// band over the diff (the diff's height on every scroll, for a sentence read once); the shell's
// notice slot (`CliBanner`'s, for facts about the app, not about one review). Not covered: a rail
// the reader has put away, and a diff that failed to load, where the picker takes the rail.
//
// One place per review, decided here (`leftOutAt`), and every surface that could draw the line
// asks: so it is never drawn twice, and a surface added later cannot leave it out by not knowing
// the rule.

/** The line's list, in the order it is read: the field names, then the files of a review folder
 * this build does not read, both drawn as code because they are the file's own words and the
 * only way to say what is missing, then the counts, which are plain words. All empty never
 * happens: an origin carries a record only when something was left out. */
export type LeftOutList = { fields: string[]; files: string[]; counts: string[] };

/** The one sentence before the list, the same for every file. "rvw", not "Reviewer": the CLI
 * wrote the file, and the reader may well have two of them installed. */
export const LEFT_OUT_LEAD = "Written by another version of rvw. Not shown here:";

/** The surfaces that can draw the line: the Summary page, or the head of the rail. */
export type LeftOutPlace = "summary" | "rail";

/** What `place` draws for a review: its record when the line belongs there, else null. A review
 * with an overview has the line on its Summary; one without has it on the rail. */
export function leftOutAt(
  place: LeftOutPlace,
  leftOut: ReviewLeftOut | null,
  hasOverview: boolean,
): ReviewLeftOut | null {
  return place === homeOf(hasOverview) ? leftOut : null;
}

/** Where a line about the opened files goes: the Summary a review opens on, else the head of
 * the rail beside the diff it opens on. */
function homeOf(hasOverview: boolean): LeftOutPlace {
  return hasOverview ? "summary" : "rail";
}

/** The line for a sealed folder or zip whose files changed after `rvw emit` sealed them
 * (`ReviewDigest`'s `differs`). A fact about the file, like the left-out line: the review still
 * opens, but what is on screen is not what the gate checked, and a reader deciding whether to
 * trust a finding has a right to know. */
export const EDITED_SINCE_LINE =
  "Edited since rvw wrote it: its files are not the ones rvw checked.";

/** Whether `place` draws the edited-since line: it shares the left-out line's place, so the two
 * facts about the opened files sit together. */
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
