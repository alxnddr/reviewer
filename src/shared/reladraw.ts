import * as z from "zod";
import type * as Reladraw from "reladraw";
import type { Checks, DrawOptions, Theme } from "reladraw";
import { errorMessage } from "./errors";
import type { DiagramCheck, DiagramFinding } from "./diagrams";
import { inkOn, mixColors, plainColor } from "./palette";

// A ```` ```reladraw ```` fence, drawn and checked — the one module the gate (`cli/diagrams.ts`,
// which hands `checkReladraw` to the validator) and the renderer
// (`components/document/ReladrawDiagram.tsx`, which calls `drawReladraw`) both go through, so a
// diagram `rvw` passed is a diagram the app draws, measured the same way.
//
// **The library arrives as an argument, never as an import.** `import type` is all this module
// takes from reladraw, and `verbatimModuleSyntax` erases it. That is the whole of how one module
// can serve both sides: the CLI imports reladraw statically (it is bundled into `dist/rvw.js`,
// where size is no one's launch time), and the renderer reaches it only through `import(
// "reladraw")` in one file, so a review with no diagram never loads it — which
// `ReladrawDiagram.test.ts` holds against the source and `scripts/check-bundle.mjs` against the
// build. A static import here would put it in the window's entry chunk through `src/tools/`.
//
// **One measurer.** reladraw sizes every box from its text, and its text measurement assumes a
// monospace face: `monospaceMeasurer()` is arithmetic over a 0.6 em advance, and writes the font
// stack it assumed into the SVG (Menlo first on a Mac). The gate's findings — text overflowing a
// box, two labels colliding — are measured with exactly the measurer the app draws with, or they
// describe a picture the reader never sees. A DOM-backed measurer in the app was the alternative
// and was refused for that reason, and for a second one: the app draws the SVG as an `<img>`,
// which cannot see the document's web fonts (Geist Mono included), so a width measured in one
// would be wrong in the picture anyway. The default stack names faces installed with the OS.
//
// **Theme.** The app passes a `Theme` built from the reader's palette (`reladrawTheme`, below),
// and a passed theme beats the one the file names (`diagram theme: nord`) — the diagram follows the
// reader's theme like everything else on the page. A colour written by hand still wins over any
// theme, which is why `checkReladraw` reports one as a finding: a hand-picked magenta is magenta
// on all six themes. `rvw emit --diagrams` draws its previews through the same `reladrawTheme`,
// over the app's default light and dark palettes (`tools/diagram-previews.ts`).
//
// **Crossings.** reladraw ships `edge-crossings` off ("crossings are often fine"), and the app's
// draw runs no checks at all. The gate turns it on (`checkReladraw`), as a warning like every
// other finding: in a review a crossing is where a reader traces the wrong line, and an author
// who drew one on purpose says so with `diagram checks: (edge-crossings: off)`, which the gate
// leaves alone — a file that states the check either way is obeyed.
//
// **Links.** reladraw lets a box carry a `url:`, and writes it into the SVG as an `<a>`. The app
// draws the SVG as an `<img src="data:…">`, where an SVG can neither run script, nor load
// anything, nor navigate — so a diagram's link is inert by construction rather than by a
// sanitizer this module would have to keep in step with the library. Inert is also useless to an
// author who meant it, so `checkReladraw` reports every `url:` as a `link` finding — a warning,
// since the diagram still draws — pointing them at the prose around it.

/** What this module calls on the library — the slice of reladraw's index both callers hand in. */
export type ReladrawLibrary = Pick<
  typeof Reladraw,
  "draw" | "parse" | "monospaceMeasurer" | "THEMES"
>;

/** The longest source drawn, in characters. Far past any diagram a review carries — reladraw's
 * own examples are a few hundred — and a ceiling on what an artifact can make the renderer's main
 * thread solve, since the layout is a constraint solve that runs where the reader scrolls. The
 * same number as mermaid's (`lib/mermaid.ts`), for the same reason. */
export const RELADRAW_MAX_SOURCE = 10_000;

/** Why a source is not handed to the library at all, or null when it is. An empty fence is not a
 * diagram (reladraw would draw an empty page and call it one), and an over-long one is refused by
 * size before anything is solved. Decided here so the gate refuses exactly what the app would. */
export function refuseReladraw(source: string): string | null {
  if (source.trim() === "") {
    return "the fence is empty";
  }
  if (source.length > RELADRAW_MAX_SOURCE) {
    return `the source is ${source.length} characters; a diagram may be at most ${RELADRAW_MAX_SOURCE}`;
  }
  return null;
}

/** The options every draw is made with — the one measurer, and the theme when there is one. */
function drawOptions(library: ReladrawLibrary, theme: Theme | undefined): DrawOptions {
  const measurer = library.monospaceMeasurer();
  return theme === undefined ? { measurer } : { measurer, theme };
}

/** A diagram that drew, or the reason it did not, with the source line it named. */
export type ReladrawDrawing =
  | { ok: true; svg: string; findings: DiagramFinding[] }
  | { ok: false; line: number | null; message: string };

/** reladraw's `SourceError`, read through zod rather than `instanceof`: the library is a value
 * handed in, and a caught value is `unknown` whatever the library promised. Anything thrown that
 * carries no line is still a failure — a library bug, located nowhere. */
const SourceLine = z.object({ line: z.number().int().positive() });

const MESSAGE_LIMIT = 200;

function failure(error: unknown): { ok: false; line: number | null; message: string } {
  const line = SourceLine.safeParse(error);
  const message = errorMessage(error).split("\n")[0]?.trim() ?? "";
  return {
    ok: false,
    line: line.success ? line.data.line : null,
    message:
      message === ""
        ? "the diagram could not be drawn"
        : message.length > MESSAGE_LIMIT
          ? `${message.slice(0, MESSAGE_LIMIT - 1)}…`
          : message,
  };
}

/** Whether a parsed document states `edge-crossings` itself, either way, in `diagram checks:` —
 * which reladraw flattens to the attribute `checks.edge-crossings`. */
function statesCrossings(document: unknown): boolean {
  let stated = false;
  walkStrings(document, (key) => {
    stated ||= key === "checks.edge-crossings";
  });
  return stated;
}

/** The checks a draw runs: none unless findings are asked for; then the defaults under what the
 * file says; and with `crossings`, `edge-crossings` on as well unless the file states it. The
 * function form is reladraw's own (`DrawOptions.checks`), called after the source has parsed, so
 * parsing it again here cannot throw. */
function checksFor(
  library: ReladrawLibrary,
  source: string,
  options: { findings?: boolean; crossings?: boolean },
): DrawOptions["checks"] {
  if (options.findings !== true) {
    return false;
  }
  if (options.crossings !== true) {
    return undefined;
  }
  return (fromFile: Checks): Checks =>
    statesCrossings(library.parse(source)) ? fromFile : { ...fromFile, "edge-crossings": true };
}

/** Source in, SVG out, in `theme` when given. Never throws — the source is artifact text, and the
 * renderer calls this during a render. `findings` are reladraw's own (`layout`) — computed only
 * when asked, since the app draws regardless of them and the solve is the expensive part;
 * `crossings` adds `edge-crossings` to them (see the header). */
export function drawReladraw(
  library: ReladrawLibrary,
  source: string,
  options: { theme?: Theme; findings?: boolean; crossings?: boolean } = {},
): ReladrawDrawing {
  const refused = refuseReladraw(source);
  if (refused !== null) {
    return { ok: false, line: null, message: refused };
  }
  try {
    const checks = checksFor(library, source, options);
    const { svg, findings } = library.draw(source, {
      ...drawOptions(library, options.theme),
      ...(checks === undefined ? {} : { checks }),
    });
    return {
      ok: true,
      svg,
      findings: findings.map((finding) => ({
        kind: "layout",
        line: finding.line,
        check: finding.kind,
        message: finding.message,
      })),
    };
  } catch (error) {
    return failure(error);
  }
}

/** The gate's question about one fence: does it draw, and what about it is worth saying. A
 * hand-written colour and a link that will not be followed are said here, beside reladraw's own
 * findings — crossings included, unless the file states that check — ordered by line. */
export function checkReladraw(library: ReladrawLibrary, source: string): DiagramCheck {
  const drawing = drawReladraw(library, source, { findings: true, crossings: true });
  if (!drawing.ok) {
    return drawing;
  }
  // The source drew, so it parses: `parse` cannot throw here, and is called again rather than
  // threading the tree out of `draw`, which does not hand it back.
  const document = library.parse(source);
  return {
    ok: true,
    findings: [
      ...drawing.findings,
      ...handWrittenColors(document),
      ...diagramLinks(document),
    ].toSorted((a, b) => a.line - b.line),
  };
}

/** The keys whose value is a colour, by the last segment of reladraw's flattened attribute name:
 * `fill`, `border` and `line` on a statement, and `color` in a text's or a border's bracket
 * (`text.color`, `border.color`, `line.color`), `background` on `diagram`. */
const COLOR_KEYS = new Set(["fill", "border", "line", "color", "background"]);

/** Values that name no colour of their own: `none` paints nothing, and a `theme-…` colour is the
 * reader's theme. */
function followsTheme(value: string): boolean {
  return value === "none" || value === "transparent" || value.startsWith("theme-");
}

/** Every string-valued attribute in a parsed document, with the line of the statement it sits in
 * and the key of the object holding it. Walks the tree reladraw built rather than the text, so a
 * `#` or a `url:` inside a quoted label is a label, and an attribute is found wherever it is worn
 * from. Generic over the tree's shape — every attribute bag is a `Record<string, string>` keyed by
 * flattened names — so a statement kind added in a later reladraw is walked without an edit here. */
function walkStrings(
  document: unknown,
  visitor: (key: string, value: string, line: number, parent: string | null) => void,
): void {
  const walk = (node: unknown, line: number, parent: string | null): void => {
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, line, parent);
      }
      return;
    }
    if (typeof node !== "object" || node === null) {
      return;
    }
    const entries = Object.entries(node);
    const own = entries.find(([key]) => key === "line")?.[1];
    const here = typeof own === "number" ? own : line;
    for (const [key, value] of entries) {
      if (typeof value === "string") {
        visitor(key, value, here, parent);
      } else {
        walk(value, here, key);
      }
    }
  };
  walk(document, 1, null);
}

/** Every colour a parsed document states by hand, at its statement's line. A letter badge's
 * `text:` is the one colour not under a colour key; it is named by where it sits. */
export function handWrittenColors(document: unknown): DiagramFinding[] {
  const found: DiagramFinding[] = [];
  walkStrings(document, (key, value, line, parent) => {
    const last = key.split(".").at(-1) ?? key;
    const colored = COLOR_KEYS.has(last) || (parent === "letters" && key === "text");
    if (colored && !followsTheme(value)) {
      found.push({ kind: "color", line, key, value });
    }
  });
  return found;
}

/** Every statement that gives a box or a line a destination (`url:`), once per line. reladraw
 * keeps the value under the attribute key `url` — an address, or the first declared name — with
 * `url.links` and `url.names` beside it when there are several, so the bare key alone marks one.
 * A `url` *declaration* is not reported: it is a name, and goes nowhere until something wears it,
 * which is reported where it is worn. */
export function diagramLinks(document: unknown): DiagramFinding[] {
  const lines = new Set<number>();
  walkStrings(document, (key, _value, line) => {
    if (key === "url") {
      lines.add(line);
    }
  });
  return [...lines].map((line) => ({ kind: "link", line }));
}

// ── The reader's palette as a reladraw theme ────────────────────────────────────────────
// Drawn in the app's palette, as a mermaid diagram is (`lib/mermaid.ts`'s Theme block): the
// tokens `design/globals.css` defines per theme, read back off the document as `#rrggbb` by
// `readPalette` in the window — or taken from `tools/diagram-previews.ts`'s copy of the default
// light and dark palettes in `rvw` — mapped onto reladraw's roles. reladraw's own fourteen themes
// were the alternative and were refused for the reason mermaid's were: none of them is the
// reader's theme, and a diagram is the one block on the page that would otherwise wear somebody
// else's.
//
// A theme passed to reladraw beats the one the file names (`diagram theme: nord`), so the reader's
// theme always wins over the author's choice of palette. A colour the author wrote by hand does
// not — reladraw folds it in after any theme — which is why the gate warns about one.
//
// A token that does not resolve to a plain colour keeps reladraw's own value for that role, from
// its `light` or `dark` theme by the document's appearance: one role in the library's colour is a
// smaller wrong than a diagram that cannot be drawn.

/** The palette tokens a reladraw diagram is drawn in, by their `design/globals.css` names. A test
 * holds every one against every theme block, as `DIAGRAM_TOKENS` is held for mermaid. */
export const RELADRAW_TOKENS = [
  "background",
  "foreground",
  "secondary",
  "border",
  "border-strong",
  "text-muted",
  "primary",
  "primary-foreground",
  "warning",
] as const;

export type ReladrawToken = (typeof RELADRAW_TOKENS)[number];

/** How far toward an accent a "subtle" fill is mixed from the page — reladraw's own themes sit
 * about here (`light`'s primary-subtle is a fifth of the way from white to its green). */
const SUBTLE_MIX = 0.2;

/** A container sits between the page and a leaf box: halfway, so a box inside it still reads as
 * raised and the container as a region rather than a thing. */
const CONTAINER_MIX = 0.5;

/** The reader's palette as a reladraw `Theme`, over `base` — reladraw's own theme of the same
 * appearance, which supplies any role whose token did not resolve. Pure: the palette is read by
 * the caller (`readPalette`, or a preview's fixed palette), and `base` handed in, so nothing here
 * touches the document or the library. */
export function reladrawTheme(colors: Partial<Record<ReladrawToken, string>>, base: Theme): Theme {
  const token = (name: ReladrawToken): string | null => plainColor(colors[name]);
  const page = token("background") ?? base.background;
  const box = token("secondary") ?? base.boxFill;
  const text = token("foreground") ?? base.text;
  const muted = token("text-muted") ?? base.mutedText;
  const accent = (color: string | null, on: string | null, fallback: Theme["primary"]) =>
    color === null
      ? fallback
      : {
          color,
          subtle: mixColors(page, color, SUBTLE_MIX),
          on: on ?? inkOn(color, text, page),
        };
  return {
    background: page,
    boxFill: box,
    boxStroke: token("border-strong") ?? base.boxStroke,
    containerFill: mixColors(page, box, CONTAINER_MIX),
    containerStroke: token("border") ?? base.containerStroke,
    text,
    mutedText: muted,
    edge: muted,
    iconInk: muted,
    primary: accent(token("primary"), token("primary-foreground"), base.primary),
    secondary: accent(token("warning"), null, base.secondary),
  };
}
