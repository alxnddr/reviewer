import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as reladraw from "reladraw";
import { inkOn, mixColors } from "./palette";
import {
  checkReladraw,
  diagramLinks,
  drawReladraw,
  handWrittenColors,
  RELADRAW_MAX_SOURCE,
  RELADRAW_TOKENS,
  refuseReladraw,
  reladrawTheme,
  type ReladrawToken,
} from "./reladraw";
import { THEME_IDS } from "./themes";

// The one draw the gate and the app share, run against the real library: tests are not bundled
// into the window, so importing reladraw here is free, and a pinned version is what the claims
// below are about (`package.json` pins 0.37.0 exactly; a bump re-runs these).

const TWO_BOXES = 'node a "Parser"\nnode b "Renderer" right of a\nedge a -> b';

describe("refuseReladraw", () => {
  it("refuses an empty fence and an over-long one before the library is asked", () => {
    expect(refuseReladraw("  \n")).toBe("the fence is empty");
    expect(refuseReladraw("x".repeat(RELADRAW_MAX_SOURCE))).toBeNull();
    expect(refuseReladraw("x".repeat(RELADRAW_MAX_SOURCE + 1))).toContain(
      String(RELADRAW_MAX_SOURCE),
    );
  });
});

describe("drawReladraw", () => {
  it("draws an SVG with the one measurer's font stack", () => {
    const drawing = drawReladraw(reladraw, TWO_BOXES);
    expect(drawing.ok).toBe(true);
    const svg = drawing.ok ? drawing.svg : "";
    expect(svg).toMatch(/^<svg /u);
    // The gate measures with the same measurer: what it says about widths is true of this font.
    const family = reladraw.monospaceMeasurer().fontFamily.replaceAll('"', "'");
    expect(svg).toContain(`font-family="${family}"`);
  });

  it("names the source line of a statement it cannot draw, and never throws", () => {
    expect(drawReladraw(reladraw, 'node a "A"\nnode b "B" right of zz')).toEqual({
      ok: false,
      line: 2,
      message: expect.stringContaining('"zz"') as unknown,
    });
    expect(drawReladraw(reladraw, "nod a")).toMatchObject({ ok: false, line: 1 });
    expect(drawReladraw(reladraw, "")).toEqual({
      ok: false,
      line: null,
      message: "the fence is empty",
    });
  });

  it("draws in a theme handed in, over the one the file names", () => {
    const theme = { ...reladraw.DARK_THEME, background: "#123456" };
    const drawing = drawReladraw(reladraw, `diagram theme: nord\n${TWO_BOXES}`, { theme });
    expect(drawing.ok && drawing.svg).toContain('fill="#123456"');
  });

  it("finds nothing unless asked, so the app's draw skips the checks", () => {
    const crossing = 'node a "A"\nnode b "B" right of a\nnode c "C" right of b\nedge a -> c';
    expect(drawReladraw(reladraw, crossing)).toMatchObject({ ok: true, findings: [] });
    expect(drawReladraw(reladraw, crossing, { findings: true })).toMatchObject({
      ok: true,
      findings: [{ kind: "layout", line: 4, check: "edge-node-overlap" }],
    });
  });
});

describe("checkReladraw", () => {
  it("passes a clean diagram with nothing to say", () => {
    expect(checkReladraw(reladraw, TWO_BOXES)).toEqual({ ok: true, findings: [] });
  });

  it("is the draw's failure when the source does not draw", () => {
    expect(checkReladraw(reladraw, "nod a")).toMatchObject({ ok: false, line: 1 });
  });

  it("reports layout findings and hand-written colours together, by line", () => {
    const source = [
      'node a "A"',
      'node b "B" right of a fill: #ff00ff',
      'node c "C" right of b',
      "edge a -> c",
    ].join("\n");
    const check = checkReladraw(reladraw, source);
    expect(check).toEqual({
      ok: true,
      findings: [
        { kind: "color", line: 2, key: "fill", value: "#ff00ff" },
        expect.objectContaining({ kind: "layout", line: 4 }) as unknown,
      ],
    });
  });

  it("reports a link it will draw but the app will not follow", () => {
    const source = 'node a "A"  url: "https://example.com"\nnode b "B" right of a';
    expect(checkReladraw(reladraw, source)).toEqual({
      ok: true,
      findings: [{ kind: "link", line: 1 }],
    });
  });
});

describe("diagramLinks", () => {
  const links = (source: string) => diagramLinks(reladraw.parse(source));

  it("finds a url: on a box and on a line, by address or by declared name, once per statement", () => {
    const source = [
      'url docs  "https://x.dev" (name: "Docs")  "https://y.dev" (name: "More")',
      'node a "A"  url: "https://example.com"',
      'node b "B" right of a  url: docs',
      'edge a -> b "x"  url: "https://e.com"',
    ].join("\n");
    expect(links(source)).toEqual([
      { kind: "link", line: 2 },
      { kind: "link", line: 3 },
      { kind: "link", line: 4 },
    ]);
  });

  it("leaves a declaration nothing wears, and a url inside a label, alone", () => {
    const source = ['url docs "https://x.dev"', 'node a "see url: https://x.dev"'].join("\n");
    expect(links(source)).toEqual([]);
  });
});

describe("handWrittenColors", () => {
  const colors = (source: string) => handWrittenColors(reladraw.parse(source));

  it("finds a colour wherever it is written — statement, bracket, style, default, diagram", () => {
    const source = [
      "diagram background: #1e2229 text: (color: #e0e0e0)",
      "style hot  border: red  line: rgb(1,2,3)",
      "default edge  text: (color: #9aa5b1, size: small)",
      'node host "Host"  border: (color: #d2904e, thickness: thick)',
      'node b "B" (color: blue) right of host',
    ].join("\n");
    expect(colors(source)).toEqual([
      { kind: "color", line: 1, key: "background", value: "#1e2229" },
      { kind: "color", line: 1, key: "text.color", value: "#e0e0e0" },
      { kind: "color", line: 2, key: "border", value: "red" },
      { kind: "color", line: 2, key: "line", value: "rgb(1,2,3)" },
      { kind: "color", line: 3, key: "text.color", value: "#9aa5b1" },
      { kind: "color", line: 4, key: "border", value: "#d2904e" },
      { kind: "color", line: 5, key: "color", value: "blue" },
    ]);
  });

  it("finds a letter badge's colours, whose text colour sits under no colour key", () => {
    expect(colors('icon gh  letters: "GH"  fill: #24292f  text: white')).toEqual([
      { kind: "color", line: 1, key: "fill", value: "#24292f" },
      { kind: "color", line: 1, key: "text", value: "white" },
    ]);
  });

  it("leaves theme colours, `none`, and a `#` inside a label alone", () => {
    const source = [
      "style synced  fill: theme-primary-subtle  border: theme-primary",
      'node a "Issue #12"  fill: none',
      'node b "B" right of a  fill: transparent',
    ].join("\n");
    expect(colors(source)).toEqual([]);
  });
});

const LIGHT = reladraw.THEMES["light"];
if (LIGHT === undefined) {
  throw new Error("reladraw ships a light theme");
}

const PALETTE: Record<ReladrawToken, string> = {
  background: "#ffffff",
  foreground: "#24292e",
  secondary: "#f2f2f2",
  border: "#dcddde",
  "border-strong": "#c2c3c4",
  "text-muted": "#676a6e",
  primary: "#0969da",
  "primary-foreground": "#fafafa",
  warning: "#9a6700",
};

describe("reladrawTheme", () => {
  it("draws every role from the reader's palette", () => {
    expect(reladrawTheme(PALETTE, LIGHT)).toEqual({
      background: "#ffffff",
      boxFill: "#f2f2f2",
      boxStroke: "#c2c3c4",
      containerFill: mixColors("#ffffff", "#f2f2f2", 0.5),
      containerStroke: "#dcddde",
      text: "#24292e",
      mutedText: "#676a6e",
      edge: "#676a6e",
      iconInk: "#676a6e",
      primary: { color: "#0969da", subtle: mixColors("#ffffff", "#0969da", 0.2), on: "#fafafa" },
      // The secondary accent has no foreground token, so its ink is the better of text and page.
      secondary: {
        color: "#9a6700",
        subtle: mixColors("#ffffff", "#9a6700", 0.2),
        on: inkOn("#9a6700", "#24292e", "#ffffff"),
      },
    });
  });

  it("keeps the library's own colour for a role whose token did not resolve", () => {
    const { primary: _primary, background: _background, ...rest } = PALETTE;
    const theme = reladrawTheme({ ...rest, background: "oklch(1 0 0)" }, LIGHT);
    expect(theme.background).toBe(LIGHT.background);
    expect(theme.primary).toEqual(LIGHT.primary);
    expect(theme.boxFill).toBe("#f2f2f2");
  });

  it("is a theme reladraw draws in", () => {
    const drawing = drawReladraw(reladraw, 'node a "A"', { theme: reladrawTheme(PALETTE, LIGHT) });
    expect(drawing.ok && drawing.svg).toContain('fill="#f2f2f2"');
  });
});

describe("RELADRAW_TOKENS", () => {
  // Against the source, as `DIAGRAM_TOKENS` is: a token renamed in the hand-maintained stylesheet
  // fails no build, and every reladraw diagram on that theme would fall back to the library's own
  // colours.
  const GLOBALS = readFileSync(
    fileURLToPath(new URL("../../design/globals.css", import.meta.url)),
    "utf8",
  );

  it.each(THEME_IDS)("are all defined by %s", (id) => {
    const start = GLOBALS.indexOf(`html[data-theme="${id}"] {`);
    expect(start, `no html[data-theme="${id}"] block`).not.toBe(-1);
    const block = GLOBALS.slice(start, GLOBALS.indexOf("\n}", start));
    for (const token of RELADRAW_TOKENS) {
      expect(block, `--${token} in ${id}`).toMatch(new RegExp(`^\\s*--${token}:`, "mu"));
    }
  });
});
