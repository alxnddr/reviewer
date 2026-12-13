import { withinOneLine } from "../src/shared/unshowable";

// Someone else's text as `rvw` prints it to a terminal. A review `rvw check`, `show`, `brief`,
// `carry` or `unpack` reads may come from anyone (a zip a colleague sent, a folder an agent wrote
// in another checkout), and its file names, front-matter values, places, labels and bodies reach
// the reader's terminal inside lines `rvw` composes. Unscrubbed, an ESC sequence retitles the
// window or clears the screen, U+202E makes a line read backwards, a line feed in a file name
// starts a line that reads as a problem `rvw` found, and a 200,000-character claim fills the
// scrollback. So every such string in text output goes through `shownField` (inside a line) or
// `asShowableBlock` (a body printed on lines of its own), which apply the rule the app shows
// someone else's text by (`shared/unshowable.ts`), so the two cannot disagree about what is
// stripped.
//
// Only the text form. Under `--json` every string is the review's own, exact: JSON escapes the
// control characters, and a caller that parses JSON gets data rather than a terminal's reading.
// The repository's own text (`rvw diff`'s lines, `brief`'s code) is the reader's checkout and is
// printed as it is.

/** The longest a field inside a line is printed: a claim, a label, a sentence about a problem. */
const MAX_FIELD = 400;

/** `text` cleaned to sit inside one printed line, and cut to `max` characters with an ellipsis. */
export function shownField(text: string, max: number = MAX_FIELD): string {
  const clean = withinOneLine(text);
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}
