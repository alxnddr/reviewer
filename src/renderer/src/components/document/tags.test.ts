import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

// Two rules about how a component tag reaches the screen that no type and no lint rule can
// see, asserted against the source the way `MermaidDiagram.test.ts` asserts mermaid's. There
// is no DOM here to render a hostile artifact into, so what is held is the shape of the code
// that would have to change for one to get through.
//
//   1. Nothing hands an MDX JSX node to `hast-util-to-jsx-runtime` as itself. remark-rehype's
//      `passThrough` is the one switch that would, and the runtime then creates an element
//      *named after the author's tag* — a `<script>` or an `<iframe src>` in an artifact
//      becomes one — and throws on an `{expression}` attribute. Tags are marked as plain
//      `div`/`span` instead (`lib/document-tags.ts`).
//   2. No `rehype-raw`, anywhere: the document tier's tags are not an HTML escape hatch, and
//      raw HTML stays text in both tiers.
//
// All of `src/` is walked, tests excluded (this file has to spell the forms out), so a
// directory added later is covered without anyone remembering this file.

const SRC = join(__dirname, "..", "..", "..", "..");

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return walk(path);
    }
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name) ? [path] : [];
  });
}

const sources = new Map<string, string>(
  walk(SRC).map((path): [string, string] => [
    relative(SRC, path).split(sep).join("/"),
    readFileSync(path, "utf8"),
  ]),
);

function filesMatching(pattern: RegExp): string[] {
  return [...sources].filter(([, source]) => pattern.test(source)).map(([name]) => name);
}

describe("a component tag never becomes an element of its own name", () => {
  it("walks the renderer, and finds the module that marks tags", () => {
    // The guards below are `toEqual([])`, which pass vacuously on an empty walk.
    expect(sources.get("renderer/src/lib/document-tags.ts")).toContain("hName");
  });

  it("never passes MDX JSX nodes through to hast", () => {
    // The option as written — a key, or react-markdown's prop — not the word, which the
    // module that marks tags names in its header to say why it does not use it.
    expect(filesMatching(/\bpassThrough\s*:/u)).toEqual([]);
    expect(filesMatching(/\bremarkRehypeOptions\s*=/u)).toEqual([]);
  });

  it("would catch one — the patterns are not vacuous", () => {
    expect(/\bpassThrough\s*:/u.test("{ passThrough: ['mdxJsxFlowElement'] }")).toBe(true);
    expect(/\bremarkRehypeOptions\s*=/u.test("<ReactMarkdown remarkRehypeOptions={o}>")).toBe(true);
  });

  it("never imports rehype-raw", () => {
    expect(filesMatching(/["']rehype-raw["']/u)).toEqual([]);
  });
});
