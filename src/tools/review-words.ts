import type { Root } from "mdast";
import { visit } from "unist-util-visit";
import { parseMarkdown } from "../shared/markdown";
import { parseDocument } from "../shared/document";

// How long the overview *reads*: the one number `rvw emit` and `rvw check` print about every
// overview ("overview prose: N words") and the one the length warning is measured with
// (`reviewWarnings`' `overviewLong`). One function, so the line an author watches while trimming
// and the warning they are trimming against can never count two different things.
//
// What is counted is **running prose**: the words of every paragraph — top-level, in a list
// item, in a blockquote, and in the content of a tag (a `<Callout>`'s text is a paragraph the
// placement pass wrapped) — and nothing else. Not counted:
//
//   - **headings**, which are signposts a reader's eye jumps between, not text read through;
//   - **tables**, which are scanned cell by cell, and whose cells are not paragraphs;
//   - **code** — a fence's source (a diagram included) and an inline code span — which would
//     otherwise spend the budget on arrows and identifiers;
//   - **tag markup and figure attributes** — a `<Diff at='…' title='…'>` costs nothing, since
//     what the reader reads there is code, and its title is a caption.
//
// The previous count was every text node outside code, headings and tables included, and that
// was the friction: authors who wrote a table of findings or a heading per section watched the
// warning fire on words nobody reads as prose, and could not tell from the warning what it had
// counted. The warning now says what it counts (`describeWarning`), and this header is where the
// rule lives.
//
// A field that does not parse as the document tier is counted the way the app falls back to
// drawing it — as comment-tier markdown — so an author mid-fix still gets a number.

/** The words of `body`'s running prose (see the header). Pure. */
export function overviewProseWords(body: string): number {
  const parsed = parseDocument(body);
  const tree: Root = parsed.ok ? parsed.tree : parseMarkdown(body);
  let words = 0;
  visit(tree, "paragraph", (paragraph) => {
    // `inlineCode` is its own node type, so a text visit inside the paragraph skips it; a
    // paragraph never holds another paragraph, so nothing here is counted twice.
    visit(paragraph, "text", (text) => {
      words += text.value.match(/\S+/gu)?.length ?? 0;
    });
    // A paragraph's own subtree is done; the outer walk need not descend into it again.
    return "skip";
  });
  return words;
}

/** The overview's prose words, read off an *untrusted* draft or artifact value — the CLI
 * prints the count on a refusal too, while the author is iterating, when there is no parsed
 * artifact to read it from. `0` for a value with no overview (there is no overview prose), the
 * count when the overview's `body` is a string, and null when there is nothing readable to
 * count: a value that is not an object, or an overview whose body is not a string — which the
 * schema reports in its own words. */
export function overviewWordsOf(value: unknown): number | null {
  if (!isRecord(value)) {
    return null;
  }
  const { overview } = value;
  if (overview === undefined) {
    return 0;
  }
  if (!isRecord(overview)) {
    return null;
  }
  const { body } = overview;
  return typeof body === "string" ? overviewProseWords(body) : null;
}

/** The overview body's length budget, in words of running prose (`overviewProseWords` in
 * `tools/review-words.ts` says which words those are). Past roughly this the overview stops
 * being the page a reader reads before the diff and becomes one they skim, and what it says is
 * better said in the chapter it is about (a layer description), where it sits beside the code.
 * A warning and not a rule, and a *default*: a large change can earn a longer overview, and so
 * can a prompt that asks for a longer shape — the gate cannot see the prompt, so the warning
 * says the number may be exceeded on purpose rather than reading as a refusal in waiting. */
export const OVERVIEW_WORD_BUDGET = 400;

/** The length `skills/present-review` asks an overview's prose to be, in the same words. */
export const OVERVIEW_WORD_AIM = { least: 100, most: 250 } as const;

/** The line every gated run prints, so the number is in front of the author before the
 * warning ever fires, with the target beside it: a bare count left an author guessing against
 * the skill. */
export function overviewWordsLine(words: number): string {
  const { least, most } = OVERVIEW_WORD_AIM;
  return `overview prose: ${words} ${words === 1 ? "word" : "words"} (aim ${least}–${most}; warns past ${OVERVIEW_WORD_BUDGET})`;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
