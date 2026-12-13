import { asShowableBlock, withinOneLine } from "../src/shared/unshowable";

// Someone else's text as `rvw` prints it to a terminal. A review `rvw check`, `show`, `brief`,
// `carry` or `unpack` reads may come from anyone (a zip a colleague sent, a folder an agent wrote
// in another checkout), and its file names, front-matter values, places, labels and bodies reach
// the reader's terminal inside lines `rvw` composes. Unscrubbed, an ESC sequence retitles the
// window or clears the screen, U+202E makes a line read backwards, a line feed in a file name
// starts a line that reads as a problem `rvw` found, and a 200,000-character claim fills the
// scrollback. So every such string in text output goes through `shownField` (inside a line) or
// `shownBlock` (a body printed on lines of its own), which apply the rule the app shows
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

/** The longest a line of a block is printed. Far past `MAX_FIELD`, because a block quotes code and
 * verbatim tool output, whose real lines run past a claim's — 1,000 characters is longer than any
 * line a code style allows and still a handful of terminal rows — but bounded, so one line of a
 * body cannot fill the scrollback (one measured at 200,016 characters did). */
const MAX_BLOCK_LINE = 1000;

/** `text` cleaned to print as lines of its own (`asShowableBlock`: tabs and line feeds kept), each
 * line cut to `MAX_BLOCK_LINE` characters with an ellipsis. */
export function shownBlock(text: string): string {
  return asShowableBlock(text)
    .split("\n")
    .map((line) => (line.length > MAX_BLOCK_LINE ? `${line.slice(0, MAX_BLOCK_LINE)}…` : line))
    .join("\n");
}
