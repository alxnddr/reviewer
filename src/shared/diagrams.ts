import { visit } from "unist-util-visit";
import type { Root } from "mdast";

// The fenced diagrams of the document tier: which info strings name one, where each fence sits in
// its field, and the verdict a checker hands back about one — everything about a diagram fence
// the gate and the renderer have to agree on, with no diagram library in it.
//
// A diagram is a **fence**, never a tag (`shared/document-components.ts` says why: `A <--> D` is a
// JSX parse error and a fence takes any text verbatim). Two languages are drawn:
//
//   - `mermaid` — drawn by `components/MermaidDiagram.tsx`, and gated by `rvw` through
//     `mermaid.parse` (`cli/diagrams.ts`, with `shared/mermaid.ts`'s config and error reading):
//     a fence that does not parse is refused at its line and column. Parse only — mermaid lays a
//     diagram out by measuring text in a live DOM, which `rvw` has not got, so what the gate
//     cannot say is how the picture will look.
//   - `reladraw` — drawn by `components/document/ReladrawDiagram.tsx` and gated by `rvw` through
//     `shared/reladraw.ts`, the one module both sides draw with.
//
// The checker is **injected** into the validator (`ValidationDeps` in `tools/review-validator.ts`)
// rather than imported by it, because `src/tools/` is bundled into the window (`lib/coverage.ts`
// imports it) and a static import of a diagram library there would put that library in the entry
// chunk — the thing `scripts/check-bundle.mjs` exists to refuse. This module only names the
// contract, so it stays node-free, library-free and in `tsconfig.shared.json`'s program.

/** The fence languages the app draws as a diagram, in the order `rvw components` lists them. */
export const DIAGRAM_LANGUAGES = ["mermaid", "reladraw"] as const;

export type DiagramLanguage = (typeof DIAGRAM_LANGUAGES)[number];

/** What an author is told about each diagram fence (`rvw components` prints it): a sentence, an
 * example, and whether `rvw` checks it before writing — `gated`, which `cli/diagrams.ts`'s table
 * of checkers is held to by a test, so the docs cannot promise a check the CLI does not run. */
export const DIAGRAM_FENCES: {
  readonly [L in DiagramLanguage]: {
    readonly description: string;
    readonly example: string;
    readonly gated: boolean;
  };
} = {
  mermaid: {
    description:
      "A mermaid diagram (flowchart, sequence, state, class, …), drawn in the reader's theme. rvw parses it and refuses one that does not parse, at its line and column; it cannot lay it out, so how it looks is for the app (or another renderer) to show.",
    example:
      "```mermaid\nsequenceDiagram\n  Client->>Server: GET /stream?after=41\n  Server-->>Client: 42, 43\n```",
    gated: true,
  },
  reladraw: {
    description:
      "A reladraw diagram — boxes placed where the source says (https://reladraw.dev, 0.37; the cheat sheet below is the language on one screen). Drawn in the reader's theme: name theme colours (theme-primary, theme-fill, …), since a colour written by hand stays that colour on every theme. rvw refuses one that does not draw, at its line, and warns about what reladraw finds in the picture — lines crossing included — and about a url:, which the app draws but does not follow. rvw emit --dry-run --diagrams <dir> writes each one as SVG, light and dark, to look at.",
    example:
      '```reladraw\nnode client "Client"\nnode server "Server" right of client (gap: 12)\nedge client -> server "resume"\n```',
    gated: true,
  },
};

/** The diagram a fence's info string asks for, or null for every other fence. Lower-cased because
 * the info string is the author's verbatim and ```` ```Reladraw ```` is the same request — the one
 * reading the renderer's `pre` and the gate's walk both go through, so a fence one draws is a
 * fence the other checks. */
export function diagramLanguage(info: string | null | undefined): DiagramLanguage | null {
  const name = info?.trim().toLowerCase() ?? "";
  return DIAGRAM_LANGUAGES.find((language) => language === name) ?? null;
}

/** A diagram fence's source as the renderer reads it off the rendered `pre`, made the string the
 * gate read off the tree (`diagramFences`'s `source`, mdast's `code.value`). The two differ by one
 * character: `mdast-util-to-hast`'s code handler writes `node.value + "\n"` (and nothing for an
 * empty value), so the text in the hast `code` element ends in a newline the author's source does
 * not. Unstripped, the drawer and the gate are handed different strings — a fence of exactly the
 * size limit passes `rvw` and is refused in the app as one character over, and nothing the gate
 * measured is ever the very string drawn. Exactly one `\n` is taken, so this inverts the handler
 * whatever the fence ends in (a source that itself ends in a blank line keeps its own newline). */
export function fenceSource(renderedText: string): string {
  return renderedText.endsWith("\n") ? renderedText.slice(0, -1) : renderedText;
}

/** One diagram fence in a field: its language, its source as the drawer receives it, and where the
 * fence opens — 1-based line and column within the field's own string, the locator every
 * document-tier problem uses. The source's line `n` is the field's line `line + n`: a fenced
 * block's content starts on the line after its opening fence and takes no lazy continuation, so
 * the offset is exact even inside a list item or a block quote. */
export type DiagramFence = {
  language: DiagramLanguage;
  source: string;
  line: number;
  column: number;
};

/** Every diagram fence in a tree, in document order — nested ones (in a tag's children, a list
 * item, a quote) included, since the renderer draws a fence wherever it stands. */
export function diagramFences(tree: Root): DiagramFence[] {
  const fences: DiagramFence[] = [];
  visit(tree, "code", (node) => {
    const language = diagramLanguage(node.lang);
    if (language !== null) {
      fences.push({
        language,
        source: node.value,
        line: node.position?.start.line ?? 1,
        column: node.position?.start.column ?? 1,
      });
    }
  });
  return fences;
}

/** Something about a diagram that draws but may not read as its author meant — advice, never a
 * refusal (the drawer draws it as written either way):
 *
 * - `layout` — the drawer's own finding (`reladraw`'s text overlapping text, a line through a
 *   box, …), with its check's name so an author can look it up or switch it off in the source.
 * - `color` — a colour written by hand. The app draws every diagram in the reader's theme, and a
 *   hand-written colour wins over any theme, so `fill: #ff00ff` is a magenta box on all six of
 *   them, legible on some. A `theme-…` colour follows the theme and is the fix.
 * - `link` — a box or a line given a destination (`url:`). The app draws a diagram as an image,
 *   where nothing is clickable (`components/document/ReladrawDiagram.tsx` says why that is the
 *   point), so the link does nothing for the reader; said, so an author does not ship a diagram
 *   whose links silently go nowhere, and puts the link in the prose around it instead.
 *
 * `line` is 1-based within the diagram's source. A closed union, so the sentence each kind is
 * reported with is a compile-time obligation (`describeWarning`). */
export type DiagramFinding =
  | { kind: "layout"; line: number; check: string; message: string }
  | { kind: "color"; line: number; key: string; value: string }
  | { kind: "link"; line: number };

/** What a checker says about one diagram's source: it draws (with what is worth saying about the
 * drawing), or it cannot be drawn at all — the drawer's own sentence, at the source line it named
 * when it named one. The second arm is a gate problem (exit 1, nothing written); the first arm's
 * findings are warnings that never move the exit code. */
export type DiagramCheck =
  | { ok: true; findings: DiagramFinding[] }
  /** `column`, 1-based within that source line, when the checker names one (mermaid's parsers
   * do; reladraw names a statement's line only). */
  | { ok: false; line: number | null; column?: number; message: string };

/** The checkers the CLI shell hands the validator, by language. A language with no checker is
 * drawn by the app and simply not gated — which is what every language is when the validator is
 * called with no deps at all (its own tests, a caller with no drawer). */
export type DiagramCheckers = {
  readonly [L in DiagramLanguage]?: (source: string) => DiagramCheck;
};
