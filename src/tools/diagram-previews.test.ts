import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as reladraw from "reladraw";
import { RELADRAW_TOKENS } from "../shared/reladraw";
import {
  diagramPreviews,
  PREVIEW_APPEARANCES,
  PREVIEW_PALETTES,
  previewLines,
  type PreviewAppearance,
} from "./diagram-previews";

const CLEAN = 'node a "A"\nnode b "B"  right of a\nedge a -> b';
const fence = (source: string): string => `\`\`\`reladraw\n${source}\n\`\`\``;

describe("diagramPreviews", () => {
  it("draws each reladraw fence in both palettes, named by field and index", () => {
    const previews = diagramPreviews(reladraw, {
      overview: { title: "T", body: `Intro.\n\n${fence(CLEAN)}\n\n${fence(CLEAN)}` },
      layers: [
        { label: "one" },
        {
          label: "two",
          description: fence(CLEAN),
          children: [{ label: "two.one", description: `A.\n\n${fence(CLEAN)}` }],
        },
      ],
    });
    expect(previews.map((preview) => [preview.name, preview.line])).toEqual([
      ["overview.1", 3],
      ["overview.2", 9],
      ["layer-2.1", 1],
      ["layer-2.1.1", 3],
    ]);
    expect(previews[2]?.site).toEqual({ at: "layer", layer: "2" });
    expect(previews[0]?.files.map((file) => file.file)).toEqual([
      "overview.1.light.svg",
      "overview.1.dark.svg",
    ]);
    expect(previews[0]?.files[0]?.svg).toContain(PREVIEW_PALETTES.light.background);
    expect(previews[0]?.files[1]?.svg).toContain(PREVIEW_PALETTES.dark.background);
    expect(previews.every((preview) => preview.problem === null)).toBe(true);
  });

  it("leaves mermaid to the window, and reads past what the gate would refuse", () => {
    const previews = diagramPreviews(reladraw, {
      overview: { body: "```mermaid\nflowchart LR\n  A --> B\n```" },
      layers: [42, { description: 7 }, { description: fence(CLEAN), children: "no" }],
    });
    expect(previews.map((preview) => preview.name)).toEqual(["layer-3.1"]);
  });

  it("carries a finding as the gate's warning, and a refusal as its problem", () => {
    const crossing = [
      'node a "A"',
      'node b "B"  right of a (gap: wide)',
      'node c "C"  below a (gap: wide)',
      'node d "D"  below b (gap: wide)',
      "edge a -> d",
      "edge b -> c",
    ].join("\n");
    const previews = diagramPreviews(reladraw, {
      overview: { body: `${fence(crossing)}\n\n${fence('node a "A"\nnode b "B" below nowhere')}` },
      layers: [],
    });
    expect(previews[0]?.warnings).toMatchObject([
      { kind: "diagramFinding", line: 7, finding: { kind: "layout", check: "edge-crossings" } },
    ]);
    expect(previews[1]).toMatchObject({
      files: [],
      problem: { kind: "diagramInvalid", line: 12, language: "reladraw" },
    });
    const lines = previewLines(
      previews.map((preview) => ({ ...preview, files: preview.files.map((file) => file.file) })),
      "/tmp/previews",
    );
    expect(lines[0]).toBe(
      "diagram previews: 2 reladraw diagram(s), 1 drawn and written to /tmp/previews",
    );
    expect(lines[1]).toBe("  overview.1: overview.1.light.svg, overview.1.dark.svg — 1 finding(s)");
    expect(lines[2]).toContain("overview body 7:1 reladraw diagram:");
    expect(lines[3]).toBe("  overview.2: not drawn");
    expect(lines[4]).toContain("overview body 12:1 the reladraw diagram does not draw:");

    // What the run's report prints anyway — a clean run's warnings, a refusal's problems — is
    // counted under the preview, not said twice.
    const said = new Set([lines[2]?.slice(6) ?? "", lines[4]?.slice(6) ?? ""]);
    expect(
      previewLines(
        previews.map((preview) => ({ ...preview, files: preview.files.map((file) => file.file) })),
        "/tmp/previews",
        said,
      ).slice(1),
    ).toEqual([
      "  overview.1: overview.1.light.svg, overview.1.dark.svg — 1 finding(s), among the warnings",
      "  overview.2: not drawn — among the problems",
    ]);
  });

  it("never says it wrote previews when no diagram drew", () => {
    const previews = diagramPreviews(reladraw, {
      overview: { body: fence('node a "A"\nnode b "B" below nowhere') },
      layers: [],
    });
    expect(
      previewLines(
        previews.map((preview) => ({ ...preview, files: preview.files.map((file) => file.file) })),
        "out",
      )[0],
    ).toBe("diagram previews: 1 reladraw diagram(s), none drawn — nothing written to out");
  });

  it("says so when there is nothing to draw", () => {
    expect(previewLines([], "out")).toEqual([
      "diagram previews: no reladraw diagram in the draft — nothing written to out",
    ]);
  });
});

// The previews' palettes are the stylesheet's default themes as the window resolves them, written
// out because `rvw` ships without the stylesheet; this converts the stylesheet's `oklch()` back
// (the CSS Color 4 matrices) and holds the copy to it.

function oklchToHex(l: number, c: number, h: number): string {
  const hue = (h * Math.PI) / 180;
  const a = c * Math.cos(hue);
  const b = c * Math.sin(hue);
  const lms = [
    (l + 0.3963377774 * a + 0.2158037573 * b) ** 3,
    (l - 0.1055613458 * a - 0.0638541728 * b) ** 3,
    (l - 0.0894841775 * a - 1.291485548 * b) ** 3,
  ] as const;
  const linear = [
    4.0767416621 * lms[0] - 3.3077115913 * lms[1] + 0.2309699292 * lms[2],
    -1.2684380046 * lms[0] + 2.6097574011 * lms[1] - 0.3413193965 * lms[2],
    -0.0041960863 * lms[0] - 0.7034186147 * lms[1] + 1.707614701 * lms[2],
  ];
  const encode = (x: number): string => {
    const v = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(Math.max(v, 0), 1) * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${linear.map((x) => encode(x)).join("")}`;
}

const STYLESHEET = readFileSync(
  fileURLToPath(new URL("../../design/globals.css", import.meta.url)),
  "utf8",
);

const THEME_OF: Record<PreviewAppearance, string> = { light: "pierre-light", dark: "pierre-dark" };

function tokenIn(theme: string, token: string): string {
  const block = new RegExp(`html\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`, "u").exec(
    STYLESHEET,
  );
  const value =
    new RegExp(`--${token}:\\s*([^;]+);`, "u").exec(block?.[1] ?? "")?.[1]?.trim() ?? "";
  const oklch = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/u.exec(value);
  return oklch === null ? value : oklchToHex(Number(oklch[1]), Number(oklch[2]), Number(oklch[3]));
}

describe("PREVIEW_PALETTES", () => {
  it.each(PREVIEW_APPEARANCES)("is the stylesheet's default %s theme, resolved", (appearance) => {
    for (const token of RELADRAW_TOKENS) {
      expect([token, PREVIEW_PALETTES[appearance][token]]).toEqual([
        token,
        tokenIn(THEME_OF[appearance], token),
      ]);
    }
  });
});
