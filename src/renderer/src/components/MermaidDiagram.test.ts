import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..", "..");
const LOADER = "renderer/src/components/MermaidDiagram.tsx";

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return walk(path);
    }
    return /\.tsx?$/u.test(entry.name) ? [path] : [];
  });
}

const sources = new Map<string, string>(
  walk(SRC)
    .filter((path) => !/\.test\.tsx?$/u.test(path))
    .map((path): [string, string] => [
      relative(SRC, path).split(sep).join("/"),
      readFileSync(path, "utf8"),
    ]),
);

function filesMatching(pattern: RegExp): string[] {
  return [...sources].filter(([, source]) => pattern.test(source)).map(([name]) => name);
}

const STATIC_IMPORT = /\bimport\s+(?<clause>[^;]*?)\s+from\s+["']mermaid(?:\/[^"']*)?["']/gu;
const SIDE_EFFECT_IMPORT = /\bimport\s+["']mermaid(?:\/[^"']*)?["']/u;
const REQUIRE = /\brequire\(\s*["']mermaid(?:\/[^"']*)?["']\s*\)/u;
const DYNAMIC_IMPORT = /\bimport\(\s*["']mermaid["']\s*\)/u;

describe("mermaid is only ever loaded lazily", () => {
  it("has exactly one dynamic import, in the diagram component", () => {
    expect(filesMatching(DYNAMIC_IMPORT)).toEqual([LOADER]);
  });

  it("has no static import of mermaid's code anywhere in src/", () => {
    const offenders = [...sources].flatMap(([name, source]) =>
      [...source.matchAll(STATIC_IMPORT)]
        .filter((match) => !(match.groups?.["clause"] ?? "").startsWith("type "))
        .map(() => name),
    );
    expect(offenders).toEqual([]);
    expect(filesMatching(SIDE_EFFECT_IMPORT)).toEqual([]);
    expect(filesMatching(REQUIRE)).toEqual([]);
  });

  it("would catch one — the pattern is not vacuous", () => {
    const planted = 'import mermaid from "mermaid";\nimport {\n  render,\n} from "mermaid";';
    expect([...planted.matchAll(STATIC_IMPORT)]).toHaveLength(2);
    const erased = 'import type { MermaidConfig } from "mermaid";';
    expect(
      [...erased.matchAll(STATIC_IMPORT)].filter(
        (match) => !(match.groups?.["clause"] ?? "").startsWith("type "),
      ),
    ).toEqual([]);
  });
});

describe("raw markup", () => {
  it("is inserted by the diagram component and by nothing else", () => {
    expect(filesMatching(/dangerouslySetInnerHTML=/u)).toEqual([LOADER]);
  });

  it("never takes or calls mermaid's `bindFunctions`", () => {
    expect(sources.get(LOADER) ?? "").not.toMatch(/bindFunctions\s*[?(,}]/u);
  });
});

describe("comment surfaces keep a mermaid fence a fence", () => {
  const COMMENT_SURFACES = [
    "renderer/src/components/CommentBody.tsx",
    "renderer/src/components/CommentEvidence.tsx",
    "renderer/src/components/CommentPostable.tsx",
    "renderer/src/components/PullRequestActivity.tsx",
  ];

  it("reads the files it asserts over, and they do mount Markdown", () => {
    for (const name of COMMENT_SURFACES) {
      expect(sources.get(name) ?? "").toContain("<Markdown");
    }
  });

  it("does not pass `tier` from any of them", () => {
    for (const name of COMMENT_SURFACES) {
      expect(sources.get(name) ?? "").not.toMatch(/\btier\b/u);
    }
  });

  it("is opt-in at the source: Markdown defaults `tier` to the comment tier", () => {
    expect(sources.get("renderer/src/components/Markdown.tsx") ?? "").toContain(
      'tier = "comment",',
    );
  });
});
