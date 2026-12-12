import { describe, expect, it } from "vitest";
import * as reladraw from "reladraw";
import { DIAGRAM_FENCES, DIAGRAM_LANGUAGES, diagramFences, diagramLanguage } from "./diagrams";
import { parseDocument } from "./document";
import { parseMarkdown } from "./markdown";
import { checkReladraw } from "./reladraw";

describe("diagramLanguage", () => {
  it("reads an info string the way the renderer's fence does — case-insensitively, exactly", () => {
    expect(diagramLanguage("reladraw")).toBe("reladraw");
    expect(diagramLanguage("Reladraw")).toBe("reladraw");
    expect(diagramLanguage("MERMAID")).toBe("mermaid");
    expect(diagramLanguage("mermaid-js")).toBeNull();
    expect(diagramLanguage("ts")).toBeNull();
    expect(diagramLanguage(null)).toBeNull();
    expect(diagramLanguage(undefined)).toBeNull();
  });
});

describe("diagramFences", () => {
  it("finds every diagram fence with the line and column it opens at, and nothing else", () => {
    const body = [
      "Intro.",
      "",
      "```reladraw",
      'node a "A"',
      "```",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "1. Step",
      "",
      "   ```mermaid",
      "   graph TD",
      "   ```",
    ].join("\n");
    expect(diagramFences(parseMarkdown(body))).toEqual([
      { language: "reladraw", source: 'node a "A"', line: 3, column: 1 },
      { language: "mermaid", source: "graph TD", line: 13, column: 4 },
    ]);
  });

  it("finds a fence inside a tag's children", () => {
    const parsed = parseDocument('<Callout>\n\n```reladraw\nnode a "A"\n```\n\n</Callout>');
    expect(parsed.ok && diagramFences(parsed.tree)).toEqual([
      { language: "reladraw", source: 'node a "A"', line: 3, column: 1 },
    ]);
  });
});

describe("DIAGRAM_FENCES", () => {
  it.each(DIAGRAM_LANGUAGES)("%s's example is one fence of its own language", (language) => {
    const fences = diagramFences(parseMarkdown(DIAGRAM_FENCES[language].example));
    expect(fences.map((fence) => fence.language)).toEqual([language]);
  });

  it("gives a reladraw example that draws with nothing to warn about", () => {
    const [fence] = diagramFences(parseMarkdown(DIAGRAM_FENCES.reladraw.example));
    expect(checkReladraw(reladraw, fence?.source ?? "")).toEqual({ ok: true, findings: [] });
  });
});
