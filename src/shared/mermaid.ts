import * as z from "zod";
import type { MermaidConfig } from "mermaid";
import { errorMessage } from "./errors";
import type { DiagramCheck } from "./diagrams";

// What the app's mermaid draw and `rvw`'s mermaid gate have to agree on, with no mermaid in it:
// the hardened config both initialize the library with, the sources refused before the library is
// asked, and how a parse failure becomes a line and a column in the author's source. The window
// draws through `components/MermaidDiagram.tsx` (with `lib/mermaid.ts`'s theme on top of this
// config); `rvw` parses through `cli/diagrams.ts`. `import type` is all this module takes from
// mermaid, and `verbatimModuleSyntax` erases it — `MermaidDiagram.test.ts` holds `src/` to never
// reaching mermaid's code but through the window's one dynamic import of it.

/** Far past anything a review's diagram legitimately is — a sequence across four processes is
 * a few hundred characters — and well under mermaid's own 50 000 default, because the text
 * is artifact data and the layout it drives runs on the renderer's main thread. */
export const MERMAID_MAX_TEXT_SIZE = 10_000;

/** The hardening mermaid is initialized with, every time it is — in the window, and in `rvw`'s
 * gate, so a directive the window refuses to obey the gate refuses to obey too. One exported
 * constant so it is a value a test can pin (`lib/mermaid.test.ts`) rather than an argument
 * literal that a later edit can thin out unnoticed.
 *
 * The threat: a diagram's text is **artifact data**, written by whatever agent authored the
 * review, and mermaid lets a diagram reconfigure its own renderer from inside that text —
 * `%%{init: {"securityLevel": "loose"}}%%` on the first line is a directive, and under
 * `loose` a node may carry a click handler and raw HTML labels. That is the
 * directive-override attack, and two keys close it together:
 *
 *   - `securityLevel: "strict"` is mermaid's default. It is written down anyway so that the
 *     safe value is a line someone has to delete rather than a default someone has to know.
 *   - `secure` is the list of keys a directive may **not** set. It is mermaid 12's whole
 *     default list restated: the four keys the feature was specified with, plus the two the
 *     library has added since (`suppressErrorRendering`, `maxEdges`). Mermaid 12 happens to
 *     *union* a caller's list into its default (probed: `initialize({ secure: ["x"] })`
 *     answers all six plus `x`), so four would have been enough today — but that merge is
 *     undocumented behaviour of one major version, and the list is spelled out in full so
 *     the hardening rests on what this file says rather than on it.
 *
 * `suppressErrorRendering` is what makes the failure path this app's and not the library's:
 * without it a diagram that does not parse is drawn as mermaid's own "Syntax error in text"
 * bomb, *and* the scratch element it was measured in is left behind in `document.body` (the
 * render throws before its cleanup). With it, the render just throws, and `MermaidDiagram`
 * shows the fence. It is in `secure` for that reason — a directive turning it back off would
 * be a diagram choosing to litter the page.
 *
 * No `theme` here on purpose: theming is driven from the resolved settings
 * (`lib/mermaid.ts`'s `themedMermaidConfig` lays it over this), and is not part of the hardening
 * this constant exists to pin. */
export const MERMAID_CONFIG = {
  startOnLoad: false,
  securityLevel: "strict",
  secure: [
    "secure",
    "securityLevel",
    "startOnLoad",
    "maxTextSize",
    "suppressErrorRendering",
    "maxEdges",
  ],
  maxTextSize: MERMAID_MAX_TEXT_SIZE,
  suppressErrorRendering: true,
} satisfies MermaidConfig;

/** Why a source is not handed to mermaid at all, or null when it is — decided before the library
 * is touched, for the two sources it would mishandle, and here so the gate refuses exactly what
 * the window would. An over-long text does not throw inside mermaid — it is silently swapped for a
 * diagram *of the words* "Maximum text size in diagram exceeded", which is an error dressed as a
 * result and would be inserted as one. An empty fence is simply not a diagram. Both are the
 * author's typo, and should look like one. */
export function refuseMermaid(source: string): string | null {
  if (source.trim() === "") {
    return "the fence is empty";
  }
  if (source.length > MERMAID_MAX_TEXT_SIZE) {
    return `the source is ${source.length} characters; a diagram may be at most ${MERMAID_MAX_TEXT_SIZE}`;
  }
  return null;
}

// ── Where a parse failed ────────────────────────────────────────────────────────────────
// Mermaid does not parse the text it was given. `preprocessDiagram` (mermaid 12,
// `src/preprocess.ts`) first normalizes line endings, cuts a `---` front-matter block off the top,
// deletes every `%%{…}%%` directive, deletes every `%%` comment line *with its newline*, and trims
// what leads — and the parsers' line numbers count lines of *that*. A diagram that opens with a
// comment and fails on its third line is reported as failing on its second. So `mermaidLines`
// repeats the same steps, with the same expressions, and maps each line of the cleaned text back
// to the line of the source it came from; the gate reports the source's line, which is the one
// the author can find. `cli/diagrams.test.ts` holds the mapping against the real library — front
// matter, a directive, comments, leading blank lines — so a mermaid that changes its preprocessing
// fails a test rather than pointing authors at the wrong line.

const FRONT_MATTER = /^([^\S\n\r]*)-{3}\s*[\n\r](.*?)[\n\r]\1-{3}\s*[\n\r]+/su;
const DIRECTIVE =
  /%{2}\{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!\}%{2}).|\r?\n)*))?\s*(?:\}%{2})?/giu;
const COMMENT_LINE = /^\s*%%(?!\{)[^\n]+\n?/gmu;
const HTML_TAG = /<(\w+)([^>]*)>/gu;

/** For each line of the text mermaid's parsers see, the 1-based line of `source` it came from.
 * Cleaned lines are matched to the source's in order, each to the first unclaimed source line
 * with the same text; a line the cleaning changed (a directive sharing a line with a statement)
 * takes the next unclaimed line, which is where it stood. */
export function mermaidLines(source: string): number[] {
  const normalized = source
    .replaceAll(/\r\n?/gu, "\n")
    .replaceAll(
      HTML_TAG,
      (_match, tag: string, attributes: string) =>
        `<${tag}${attributes.replaceAll(/="([^"]*)"/gu, "='$1'")}>`,
    );
  const front = FRONT_MATTER.exec(normalized);
  const body = front === null ? normalized : normalized.slice(front[0].length);
  const cleaned = body.replaceAll(DIRECTIVE, "").replaceAll(COMMENT_LINE, "").trimStart();
  const original = normalized.split("\n");
  const lines: number[] = [];
  let next = front === null ? 0 : (front[0].match(/\n/gu) ?? []).length;
  for (const line of cleaned.split("\n")) {
    const found = original.indexOf(line, next);
    const index = found === -1 ? next : found;
    lines.push(index + 1);
    next = index + 1;
  }
  return lines;
}

/** Jison's error, which most of mermaid's grammars throw: the location of the token it stopped
 * at, 1-based line and 0-based column. */
const JisonFailure = z.object({
  hash: z.object({
    loc: z.object({
      first_line: z.number().int().positive(),
      first_column: z.number().int().nonnegative(),
    }),
  }),
});

/** Langium's (`@mermaid-js/parser`'s `MermaidParseError`), which the newer grammars throw — pie,
 * packet, architecture, gitGraph, radar, treemap — 1-based line and column on each error. */
const LangiumFailure = z.object({
  result: z.object({
    lexerErrors: z.array(
      z.object({ line: z.number().optional(), column: z.number().optional(), message: z.string() }),
    ),
    parserErrors: z.array(
      z.object({
        token: z.object({ startLine: z.number().optional(), startColumn: z.number().optional() }),
        message: z.string(),
      }),
    ),
  }),
});

const MESSAGE_LIMIT = 200;

function capped(message: string): string {
  return message.length > MESSAGE_LIMIT ? `${message.slice(0, MESSAGE_LIMIT - 1)}…` : message;
}

/** A positive integer, or null — a location field that says `NaN` or nothing names no place. */
function place(value: number | undefined): number | null {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : null;
}

/** What `mermaid.parse` threw, as the gate's failure: the line and column of the *source* it
 * names (see `mermaidLines`), and one sentence. Never throws — the error is `unknown`.
 *
 * - Jison's message is a paragraph: "Parse error on line 3:", the input around the fault, a caret
 *   ruler, then "Expecting 'X', … got 'Y'" — the one line worth keeping, since the line number
 *   is already the locator.
 * - Langium's names its own line and column on each error; the first error's are used.
 * - A first line that names no diagram kind (`UnknownDiagramError`) is the first line's fault,
 *   and is said as the fix.
 * - Anything else (a grammar's semantic refusal, mermaid's edge limit) is its message's first
 *   line, located nowhere within the fence. */
export function mermaidFailure(
  source: string,
  error: unknown,
): Extract<DiagramCheck, { ok: false }> {
  const lines = mermaidLines(source);
  const sourceLine = (line: number | null): number | null =>
    line === null ? null : (lines[line - 1] ?? line);
  const message = errorMessage(error);
  const jison = JisonFailure.safeParse(error);
  if (jison.success) {
    const sentences = message
      .split("\n")
      .map((part) => part.trim())
      .filter((part) => part !== "");
    const expecting = sentences.find((part) => part.startsWith("Expecting "));
    return {
      ok: false,
      line: sourceLine(jison.data.hash.loc.first_line),
      column: jison.data.hash.loc.first_column + 1,
      message: capped(
        expecting ?? sentences[0]?.replace(/:$/u, "") ?? "the diagram does not parse",
      ),
    };
  }
  const langium = LangiumFailure.safeParse(error);
  if (langium.success) {
    const lexer = langium.data.result.lexerErrors[0];
    const parser = langium.data.result.parserErrors[0];
    const first =
      lexer === undefined
        ? parser === undefined
          ? null
          : { line: parser.token.startLine, column: parser.token.startColumn, text: parser.message }
        : { line: lexer.line, column: lexer.column, text: lexer.message };
    if (first !== null) {
      const line = place(first.line);
      const column = line === null ? null : place(first.column);
      return {
        ok: false,
        line: sourceLine(line),
        ...(column === null ? {} : { column }),
        message: capped(first.text.trim()),
      };
    }
  }
  if (error instanceof Error && error.name === "UnknownDiagramError") {
    return {
      ok: false,
      line: sourceLine(1),
      message:
        "its first line names no diagram kind mermaid knows — start with flowchart LR, sequenceDiagram, classDiagram, stateDiagram-v2, erDiagram, gantt, …",
    };
  }
  const first = message
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part !== "");
  return {
    ok: false,
    line: null,
    message: capped(first ?? "the diagram does not parse"),
  };
}
