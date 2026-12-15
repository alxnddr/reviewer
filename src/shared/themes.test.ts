import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { defaultTheme, resolveTheme, THEME_IDS, ThemeId, THEMES } from "./themes";

const GLOBALS = readFileSync(
  fileURLToPath(new URL("../../design/globals.css", import.meta.url)),
  "utf8",
);

const DIFF_TOKENS = [
  "--diff-surface",
  "--diff-add-bg",
  "--diff-del-bg",
  "--diff-add-fg",
  "--diff-del-fg",
];

const THEME_BLOCK_HEAD = /^html\[data-theme="(?<id>[^"]+)"\] \{/gmu;
const BACKGROUND_DECL = /^\s*--background:\s*(?<value>[^;]+);/mu;
const HEX_COLOR = /^#(?<digits>[\da-f]{6})$/iu;
const OKLCH_COLOR = /^oklch\(\s*(?<l>[\d.]+)(?<pct>%?)\s+(?<c>[\d.]+)\s+(?<h>[\d.]+)\s*\)$/u;

function themeBlock(id: string): string {
  const start = GLOBALS.indexOf(`html[data-theme="${id}"] {`);
  expect(start, `no html[data-theme="${id}"] block`).not.toBe(-1);
  return GLOBALS.slice(start, GLOBALS.indexOf("\n}", start));
}

function oklchToHex(l: number, c: number, hueDegrees: number): string {
  const hue = (hueDegrees * Math.PI) / 180;
  const a = c * Math.cos(hue);
  const b = c * Math.sin(hue);
  const long = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
    -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
    -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
  ];
  const digits = linear.map((channel) => {
    const clipped = Math.min(Math.max(channel, 0), 1);
    const encoded = clipped <= 0.0031308 ? 12.92 * clipped : 1.055 * clipped ** (1 / 2.4) - 0.055;
    return Math.round(encoded * 255)
      .toString(16)
      .padStart(2, "0");
  });
  return `#${digits.join("")}`;
}

function cssColorToHex(css: string): string {
  const hex = HEX_COLOR.exec(css);
  if (hex !== null) {
    return `#${hex.groups!.digits!.toLowerCase()}`;
  }
  const oklch = OKLCH_COLOR.exec(css);
  if (oklch === null) {
    throw new Error(`--background is in a form this test cannot convert: ${css}`);
  }
  const { l, pct, c, h } = oklch.groups!;
  return oklchToHex(Number(l) / (pct === "%" ? 100 : 1), Number(c), Number(h));
}

describe("globals.css and themes.ts", () => {
  it("carries exactly one html[data-theme] block per curated theme, and none besides", () => {
    const inCss = [...GLOBALS.matchAll(THEME_BLOCK_HEAD)].map((match) => match.groups!.id!);
    expect(inCss.toSorted()).toEqual([...THEME_IDS].toSorted());
  });

  it("defines the full diff-signal set inside every theme block", () => {
    for (const theme of THEMES) {
      const block = themeBlock(theme.id);
      for (const token of DIFF_TOKENS) {
        expect(block).toContain(`${token}:`);
      }
      expect(block).toContain("--background:");
    }
  });

  it("pins every windowBackground to the --background its theme block paints", () => {
    for (const theme of THEMES) {
      const declared = BACKGROUND_DECL.exec(themeBlock(theme.id))?.groups?.value?.trim();
      expect(declared, `no --background in the ${theme.id} block`).toBeDefined();
      expect(cssColorToHex(declared!), theme.id).toBe(theme.windowBackground.toLowerCase());
    }
  });
});

describe("resolveTheme and defaultTheme", () => {
  it("resolves a curated id to its own appearance", () => {
    expect(resolveTheme("dracula")).toEqual({ id: "dracula", appearance: "dark" });
    expect(resolveTheme("github-light")).toEqual({ id: "github-light", appearance: "light" });
  });

  it("seeds the OS-appropriate default when nothing is chosen yet", () => {
    expect(defaultTheme(true)).toBe("pierre-dark");
    expect(defaultTheme(false)).toBe("pierre-light");
  });

  it("accepts every curated id and rejects unknown or removed values", () => {
    expect(ThemeId.safeParse("dracula").success).toBe(true);
    expect(ThemeId.safeParse("system").success).toBe(false);
    expect(ThemeId.safeParse("solarized").success).toBe(false);
  });
});
