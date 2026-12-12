import type { Element, Nodes } from "hast";
import { toHast } from "mdast-util-to-hast";
import { describe, expect, it } from "vitest";
import { diagramFences, fenceSource } from "../../../shared/diagrams";
import { parseDocument } from "../../../shared/document";
import { RELADRAW_MAX_SOURCE, refuseReladraw } from "../../../shared/reladraw";
import { readFence } from "./mermaid";
import { svgDataUrl } from "./reladraw";

// The window's half of drawing a reladraw fence: the image a drawing becomes, and that the source
// the app draws is the very string the gate checked. The theme it is drawn in is
// `shared/reladraw.ts`'s, tested there; its size and zoom are `lib/diagram-view.ts`'s.

describe("svgDataUrl", () => {
  it("encodes the SVG's UTF-8 bytes, so any label survives", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>Größe → 数据</text></svg>';
    const url = svgDataUrl(svg);
    expect(url.startsWith("data:image/svg+xml;base64,")).toBe(true);
    const decoded = Buffer.from(url.slice("data:image/svg+xml;base64,".length), "base64");
    expect(decoded.toString("utf8")).toBe(svg);
  });

  it("encodes a large SVG without blowing the argument limit", () => {
    const svg = `<svg>${"x".repeat(300_000)}</svg>`;
    const decoded = Buffer.from(svgDataUrl(svg).split(",")[1] ?? "", "base64");
    expect(decoded.toString("utf8")).toBe(svg);
  });
});

describe("the source the app draws is the source rvw checked", () => {
  /** Every `pre` the rendered tree holds, in document order. */
  function pres(node: Nodes): Element[] {
    if (node.type === "element" && node.tagName === "pre") {
      return [node];
    }
    return "children" in node ? node.children.flatMap((child) => pres(child)) : [];
  }

  /** What each side reads off one field: the gate off the mdast tree (`diagramFences`), the
   * renderer off the hast `pre` that tree becomes (`readFence`, then `fenceSource`) — the real
   * `mdast-util-to-hast` `react-markdown` runs, so the newline its code handler adds is the real
   * one. */
  function bothReadings(text: string): { gate: string[]; app: string[] } {
    const parsed = parseDocument(text);
    if (!parsed.ok) {
      throw new Error(parsed.failure.message);
    }
    const gate = diagramFences(parsed.tree).map((fence) => fence.source);
    const app = pres(toHast(parsed.tree)).flatMap((pre) => {
      const fence = readFence(pre);
      return fence === null ? [] : [fenceSource(fence.text)];
    });
    return { gate, app };
  }

  it("agrees on every fence — top level, nested, ending in a blank line, and empty", () => {
    const text = [
      "Intro.",
      "",
      "```reladraw",
      'node a "A"',
      "```",
      "",
      "- a step",
      "",
      "  ```reladraw",
      '  node b "B"',
      "",
      "  ```",
      "",
      "```reladraw",
      "```",
    ].join("\n");
    const { gate, app } = bothReadings(text);
    expect(gate).toEqual(['node a "A"', 'node b "B"\n', ""]);
    expect(app).toEqual(gate);
  });

  it("accepts a source of exactly the limit on both sides, refused by neither", () => {
    const source = `${"x".repeat(RELADRAW_MAX_SOURCE - 1)}y`;
    const { gate, app } = bothReadings(`\`\`\`reladraw\n${source}\n\`\`\``);
    expect(gate).toEqual([source]);
    expect(app).toEqual([source]);
    expect(app.map((read) => refuseReladraw(read))).toEqual([null]);
  });
});
