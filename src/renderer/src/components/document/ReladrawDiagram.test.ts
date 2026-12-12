import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

// How reladraw is reached, and how its output reaches the page — asserted against the source, as
// `MermaidDiagram.test.ts` asserts mermaid's, because no type or lint rule sees either and there
// is no DOM here to watch a chunk request or an image in.
//
//   1. reladraw's code is reached through `import("reladraw")`, in `ReladrawDiagram.tsx`, and
//      nothing else under `src/`. `src/shared/reladraw.ts` is shared with the CLI and bundled into
//      the window through `src/tools/`, so a static import there — the natural edit, since the CLI
//      itself imports reladraw statically — would put the library in the entry chunk of every
//      review. `import type` is fine: `verbatimModuleSyntax` erases it.
//   2. The drawing is an image. The SVG becomes a `data:` URL on an `<img>` (`svgDataUrl`), where
//      it can run nothing, load nothing and follow no link; `MermaidDiagram.test.ts` already holds
//      `dangerouslySetInnerHTML` to mermaid's file, and this holds the component to the image.
//
// All of `src/` is walked, so a module added later is covered. `cli/` is not: the CLI is a node
// bundle, where a static import is the point.

const SRC = join(__dirname, "..", "..", "..", "..");
const LOADER = "renderer/src/components/document/ReladrawDiagram.tsx";

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return walk(path);
    }
    return /\.tsx?$/u.test(entry.name) ? [path] : [];
  });
}

/** Every module under `src/`, tests excluded — tests import reladraw freely (they are not
 * bundled), and this file has to spell the forbidden forms out to look for them. */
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

const STATIC_IMPORT = /\bimport\s+(?<clause>[^;]*?)\s+from\s+["']reladraw(?:\/[^"']*)?["']/gu;
const SIDE_EFFECT_IMPORT = /\bimport\s+["']reladraw(?:\/[^"']*)?["']/u;
const EXPORT_FROM = /\bexport\s+[^;]*?\s+from\s+["']reladraw(?:\/[^"']*)?["']/u;
const REQUIRE = /\brequire\(\s*["']reladraw(?:\/[^"']*)?["']\s*\)/u;
const DYNAMIC_IMPORT = /\bimport\(\s*["']reladraw(?:\/[^"']*)?["']\s*\)/u;

describe("reladraw is only ever loaded lazily", () => {
  it("has exactly one dynamic import, in the diagram component", () => {
    expect(filesMatching(DYNAMIC_IMPORT)).toEqual([LOADER]);
  });

  it("has no static import of reladraw's code anywhere in src/", () => {
    const offenders = [...sources].flatMap(([name, source]) =>
      [...source.matchAll(STATIC_IMPORT)]
        .filter((match) => !(match.groups?.["clause"] ?? "").startsWith("type "))
        .map(() => name),
    );
    expect(offenders).toEqual([]);
    expect(filesMatching(SIDE_EFFECT_IMPORT)).toEqual([]);
    expect(filesMatching(EXPORT_FROM)).toEqual([]);
    expect(filesMatching(REQUIRE)).toEqual([]);
  });

  it("would catch one — the pattern is not vacuous", () => {
    const planted = 'import * as reladraw from "reladraw";\nimport {\n  draw,\n} from "reladraw";';
    expect([...planted.matchAll(STATIC_IMPORT)]).toHaveLength(2);
    // The shared draw's own spelling, which erases.
    const erased = 'import type * as Reladraw from "reladraw";';
    expect(
      [...erased.matchAll(STATIC_IMPORT)].filter(
        (match) => !(match.groups?.["clause"] ?? "").startsWith("type "),
      ),
    ).toEqual([]);
  });

  it("reads the modules it asserts over", () => {
    // The guards above are `toEqual([])`, which pass on an empty read.
    expect(sources.get(LOADER)).toContain('import("reladraw")');
    expect(sources.get("shared/reladraw.ts")).toContain(
      'import type * as Reladraw from "reladraw"',
    );
  });
});

describe("a reladraw drawing", () => {
  it("is drawn as an image from a data URL, never inserted as markup", () => {
    const component = sources.get(LOADER) ?? "";
    expect(component).toContain("<img");
    expect(component).toMatch(/src=\{image\.src\}/u);
    expect(component).toContain("svgDataUrl(");
    // As code, not prose: the header names the attribute to say why it is absent.
    expect(component).not.toMatch(
      /\binnerHTML\s*=|dangerouslySetInnerHTML=|createContextualFragment\(|insertAdjacentHTML\(/u,
    );
  });
});
