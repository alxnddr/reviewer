import type { Element } from "hast";
import type { MermaidConfig } from "mermaid";
import { errorMessage } from "../../../shared/errors";
import { diagramLanguage } from "../../../shared/diagrams";
import { MERMAID_CONFIG, refuseMermaid } from "../../../shared/mermaid";
import { plainColor } from "../../../shared/palette";

// The decisions behind a ```mermaid fence, with no mermaid in them. `MermaidDiagram.tsx` is
// the effectful half — the lazy load of the library, the `initialize` per theme, the SVG
// insertion — and everything it *decides* is here so it can be tested under node, where there
// is no DOM for mermaid to measure text in and therefore no way to render a diagram at all.
//
// The only thing this module takes from the library is a type, and `verbatimModuleSyntax`
// erases an `import type` entirely — which matters, because `MermaidDiagram.test.ts` asserts
// that no module in `src/` reaches mermaid's *code* except through `import(`. The dependency
// is the largest thing in the renderer, and a review without a diagram must never pay for it.
//
// The hardened `MERMAID_CONFIG` and the refusal of an empty or over-long source are not here but
// in `shared/mermaid.ts`, because `rvw`'s gate parses every fence under the same config before
// the window ever sees it (`cli/diagrams.ts`): a source the gate passed and the window refused, or
// the other way round, would be a gate that does not mean what it says. The palette arithmetic
// (`plainColor`) moved to `shared/palette.ts` for the same reason — `rvw emit --diagrams` draws
// reladraw previews in the app's palette with it.

/** A fenced block as its author wrote it: the info string's first word, and the text. */
export type Fence = { language: string | null; text: string };

const LANGUAGE_CLASS = "language-";

/** Reads a fence off the `pre` element remark-rehype built for it: one `code` child, whose
 * `className` carries `language-<info>` when the author gave the fence a language and is
 * absent when they did not. Anything not of that shape is not a fence this app produced, and
 * answers null rather than a guess.
 *
 * Read here, from the hast node, rather than from the `className` the `code` renderer is
 * handed: by the time `code` renders it is already *inside* the `<pre>` the block would have
 * been, and a diagram is not preformatted text — the decision has to be taken one element up,
 * where the whole block can still be swapped for something else. */
export function readFence(pre: Element | undefined): Fence | null {
  const code = pre?.children[0];
  if (pre?.children.length !== 1 || code?.type !== "element" || code.tagName !== "code") {
    return null;
  }
  const classes = code.properties["className"];
  const language =
    (Array.isArray(classes) ? classes : [])
      .map(String)
      .find((name) => name.startsWith(LANGUAGE_CLASS))
      ?.slice(LANGUAGE_CLASS.length) ?? null;
  const text = code.children.map((child) => (child.type === "text" ? child.value : "")).join("");
  return { language, text };
}

/** The source of a mermaid fence, or null for every other block — read through `diagramLanguage`
 * (`shared/diagrams.ts`), the one reading of an info string the gate shares, which lower-cases it
 * because ```` ```Mermaid ```` is the same request. */
export function mermaidSource(pre: Element | undefined): string | null {
  const fence = readFence(pre);
  return diagramLanguage(fence?.language) === "mermaid" ? (fence?.text ?? null) : null;
}

// ── Theme ───────────────────────────────────────────────────────────────────────────────
// A diagram is drawn in the app's palette, not in one of mermaid's. The colours are the
// tokens `design/globals.css` defines per `html[data-theme]` block — the ones
// `lib/apply-settings.ts` puts in force — read back off the document by that module and
// handed here as data, so there is no second palette to keep in step with the first and a
// seventh theme themes its diagrams by existing.
//
// Mermaid's five built-in themes were the alternative (`default` on light, `dark` on dark) and
// were rejected for the reason the settings dialog has six themes rather than two: mermaid's
// `dark` is `#1f2020` nodes drawn for a `#333` page, which is nobody's Dracula and nobody's Nord.
//
// What mermaid 12 does with these, read from `themes/theme-base.js` and `config.ts` in its
// dist because the docs state none of it:
//
//   - Only `base` is modifiable, and it derives what it is not given through khroma —
//     `secondaryColor` is `primaryColor` turned 120° around the hue wheel, `lineColor` is
//     `invert(background)`. khroma parses hex, `rgb()` and `hsl()` and **throws** on
//     `oklch()`, which is what half this palette is written in. So the tokens arrive here
//     already resolved to `#rrggbb` (the browser's own colour parser does it, in
//     `readPalette`), and anything that is not exactly that is dropped rather than passed on:
//     a throw inside `initialize` would take every diagram in the app down to its fence.
//   - The hue rotation is why the neutrals are all set explicitly. On the grey Pierre themes
//     rotating a grey is a no-op, but Dracula's and Nord's surfaces carry a tint, and their
//     derived secondaries come out as a *differently* tinted grey that is in no palette.
//   - The base theme's note is `#fff5ad` with `#333` text whatever `darkMode` says — a
//     highlighter-yellow card in the middle of Nord — so the note is set too.
//   - `initialize` rebuilds the site config from mermaid's defaults on every call
//     (`setSiteConfig`), so re-initializing for a new theme leaves nothing of the old one
//     behind, and it copies its argument before writing derived variables into it.

/** The palette tokens a diagram is drawn in, by their `design/globals.css` names. */
export const DIAGRAM_TOKENS = [
  "background",
  "foreground",
  "secondary",
  "popover",
  "sidebar",
  "border",
  "border-strong",
  "text-muted",
] as const;

export type DiagramToken = (typeof DIAGRAM_TOKENS)[number];

/** What the document is wearing, as far as a diagram cares. Every colour is optional because
 * each is read through a parser that can decline it; see `plainColor`. */
export type DiagramPalette = {
  dark: boolean;
  colors: Partial<Record<DiagramToken, string>>;
  /** The prose's font stack, so a node label is set in the face of the sentence above it
   * rather than in mermaid's Trebuchet. Empty when there was none to read. */
  fontFamily: string;
};

/** Which token each mermaid variable takes. Nodes are the app's raised-surface grey with the
 * strong border, lines and arrowheads are the muted text colour (a diagram's edges are
 * secondary to its labels, as a rail's rules are to its rows), and an edge label sits on the
 * page background so it cuts the line it is written over instead of striking through it. */
const VARIABLE_TOKENS = {
  background: "background",
  primaryColor: "secondary",
  primaryTextColor: "foreground",
  primaryBorderColor: "border-strong",
  secondaryColor: "popover",
  secondaryTextColor: "foreground",
  secondaryBorderColor: "border",
  tertiaryColor: "sidebar",
  tertiaryTextColor: "foreground",
  tertiaryBorderColor: "border",
  textColor: "foreground",
  lineColor: "text-muted",
  arrowheadColor: "text-muted",
  edgeLabelBackground: "background",
  // The state diagram's name for the same thing; underived, it is the node fill, and every
  // transition label becomes a small grey plate.
  labelBackgroundColor: "background",
  noteBkgColor: "popover",
  noteTextColor: "foreground",
  noteBorderColor: "border-strong",
} as const satisfies Record<string, DiagramToken>;

/** mermaid's `themeVariables` for a palette. A token that did not resolve to a plain colour
 * costs the variables that wanted it — mermaid derives those, as it would have unthemed —
 * and never the diagram. */
export function diagramThemeVariables(palette: DiagramPalette): Record<string, string | boolean> {
  const variables: Record<string, string | boolean> = { darkMode: palette.dark };
  if (palette.dark) {
    // The base theme casts `drop-shadow(1px 2px 2px rgba(185,185,185,1))` under every node
    // whatever `darkMode` says. On a light page that is a shadow; on a dark one a light-grey
    // shadow is a glow, and the app's own dark themes elevate by fill, never by cast shadow
    // (`--elevation-surface` in `design/globals.css`). mermaid writes this one straight into
    // `filter:`, and spells its own absence `none`.
    variables["dropShadow"] = "none";
  }
  for (const [variable, token] of Object.entries(VARIABLE_TOKENS)) {
    const color = plainColor(palette.colors[token]);
    if (color !== null) {
      variables[variable] = color;
    }
  }
  if (palette.fontFamily.trim() !== "") {
    variables["fontFamily"] = palette.fontFamily;
  }
  return variables;
}

/** `MERMAID_CONFIG` with a palette laid over it — what `initialize` is actually given. The
 * hardening is spread in whole and the theme keys are the only additions, which
 * `mermaid.test.ts` pins: theming must not be the edit that thins the hardening out. */
export function themedMermaidConfig(palette: DiagramPalette): MermaidConfig {
  return { ...MERMAID_CONFIG, theme: "base", themeVariables: diagramThemeVariables(palette) };
}

/** Whether a fence is worth loading mermaid for at all. */
export type DiagramPlan = { kind: "draw" } | { kind: "refuse"; reason: string };

/** Decided before the library is touched, by `refuseMermaid` (`shared/mermaid.ts`) — the rule
 * the gate refuses by too, so a fence `rvw` passed is never refused here. Said as a sentence,
 * since it is shown under the fence. */
export function planDiagram(source: string): DiagramPlan {
  const refused = refuseMermaid(source);
  return refused === null
    ? { kind: "draw" }
    : { kind: "refuse", reason: `${refused.charAt(0).toUpperCase()}${refused.slice(1)}.` };
}

/** What became of a fence: the markup to insert, or the one line that says why there is
 * none. There is deliberately no third arm — "drawn, but empty" is a failure. */
export type DiagramOutcome = { kind: "drawn"; svg: string } | { kind: "failed"; reason: string };

/** A render that resolved. An empty string is the one success that is not one: inserted, it
 * is exactly the empty box the fallback exists to prevent. */
export function renderedOutcome(svg: string): DiagramOutcome {
  return svg.trim() === ""
    ? { kind: "failed", reason: "The diagram rendered to nothing." }
    : { kind: "drawn", svg };
}

/** Diagrams already drawn, so a fence that mounts again is its diagram in the *first* render
 * rather than a beat later.
 *
 * The overview replaces the diff pane, so every way out of it and back remounts every
 * diagram on the page. Drawn afresh each time, each one was its fence for a few frames and
 * then its SVG, and the two are different heights: the page changed height under a reader
 * who had just been put back on the paragraph they left (Back, `lib/history.ts`, or the
 * position `planDocReturn` falls back to), and they landed tens of px off. Restoring the position cannot fix that from its side — at mount the page is
 * not yet the page the position was measured on. Remembering the drawing does.
 *
 * Keyed by theme as well as source, because mermaid bakes the palette into the SVG: last
 * theme's drawing is a different drawing. Only `drawn` is remembered — a failure may be a
 * transient chunk read (`loadMermaid`), and retrying it costs nothing. Bounded, oldest out
 * first, since an SVG is tens of KB and a long session can walk many reviews and six themes.
 *
 * What is recalled is the string mermaid returned for this exact source under the hardened
 * config, unchanged — so it widens nothing about `MermaidDiagram`'s raw-markup site. */
export type DrawnDiagrams = {
  recall: (theme: string, source: string) => DiagramOutcome | null;
  remember: (theme: string, source: string, outcome: DiagramOutcome) => void;
};

export const DRAWN_DIAGRAMS_LIMIT = 48;

export function createDrawnDiagrams(limit: number = DRAWN_DIAGRAMS_LIMIT): DrawnDiagrams {
  const drawn = new Map<string, DiagramOutcome>();
  // A theme id never contains a newline, so the first one always separates the two halves.
  const keyOf = (theme: string, source: string): string => `${theme}\n${source}`;
  return {
    recall: (theme, source) => drawn.get(keyOf(theme, source)) ?? null,
    remember: (theme, source, outcome) => {
      if (outcome.kind !== "drawn") {
        return;
      }
      const key = keyOf(theme, source);
      // Re-inserted so a diagram drawn again is the newest, not the next one out.
      drawn.delete(key);
      drawn.set(key, outcome);
      for (const oldest of drawn.keys()) {
        if (drawn.size <= limit) {
          break;
        }
        drawn.delete(oldest);
      }
    },
  };
}

const ERROR_LINE_LIMIT = 160;

/** A render (or the chunk load) that threw, as one short line. Mermaid's parse errors are
 * a paragraph — the message, the offending line, a caret ruler under it, the expected token
 * set — and the source is already on screen right above, so only the first line is kept: it
 * is the one that carries the line number. */
export function failedOutcome(error: unknown): DiagramOutcome {
  const line =
    errorMessage(error)
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part !== "")
      // "Parse error on line 3:" introduces the paragraph that was just dropped; with
      // nothing after it, the colon is a sentence that stops mid-breath.
      ?.replace(/:$/u, "") ?? "";
  if (line === "") {
    return { kind: "failed", reason: "The diagram could not be drawn." };
  }
  return {
    kind: "failed",
    reason: line.length > ERROR_LINE_LIMIT ? `${line.slice(0, ERROR_LINE_LIMIT - 1)}…` : line,
  };
}
