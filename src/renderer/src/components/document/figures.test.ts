import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Three rules about the document tier's code figures (`DiffSlice.tsx`, `CodeFence.tsx`,
// `Comparison.tsx`, and `HeadLines.tsx`, which `CodeExcerpt.tsx` and `OutsideReference.tsx` draw
// through, and `FindingSlice.tsx`, the Summary's open finding, which draws through `DiffSlice`'s
// lines) that no type or lint rule can see, asserted against the source the way `DiffView.test.ts` asserts the
// diff pane's — there is no DOM here to mount a figure in.
//
//   1. Render props are passed by name. Pierre compares a component's render props shallowly,
//      and an inline arrow fails that compare on every render; the figures pass none today, and
//      one added later is held to the pane's rule.
//   2. No figure opts out of the worker pool (`disableWorkerPool`). A figure is highlighted where
//      the pane is, by the same grammars in the same theme — that sameness is the reason a
//      figure is drawn by `@pierre/diffs` at all — and off the pool it would tokenize on the UI
//      thread, under the overview's scroll.
//   3. No figure holds state of its own or reads the review store. A tag is drawn once per
//      occurrence (rows take props, `ReviewRail.tsx`), and anything a figure remembered would be
//      lost on leaving the overview and coming back — where the scroll return expects the page
//      exactly as it was. What a figure needs arrives from `Markdown` (`context.ts`).
//
// The directory is read rather than listed, so a figure added later is covered.

const sources = new Map<string, string>(
  readdirSync(__dirname)
    .filter((name) => name.endsWith(".tsx"))
    .map((name): [string, string] => [name, readFileSync(join(__dirname, name), "utf8")]),
);

const RENDER_PROP = /\brender[A-Z]\w*=\{(?<value>[^}\n]*)\}/gu;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/u;

function filesMatching(pattern: RegExp): string[] {
  return [...sources].filter(([, source]) => pattern.test(source)).map(([name]) => name);
}

describe("document figures", () => {
  it("reads the figures it asserts over", () => {
    // Every guard below is a `toEqual([])`, which passes on an empty read.
    expect([...sources.keys()]).toEqual(
      expect.arrayContaining([
        "DiffSlice.tsx",
        "CodeFence.tsx",
        "HeadLines.tsx",
        "Comparison.tsx",
        "FindingSlice.tsx",
      ]),
    );
    expect(sources.get("DiffSlice.tsx")).toContain("<FileDiff");
    expect(sources.get("Comparison.tsx")).toContain("<FileDiff");
    expect(sources.get("CodeFence.tsx")).toContain("<File ");
    expect(sources.get("HeadLines.tsx")).toContain("<FileDiff");
    expect(sources.get("FindingSlice.tsx")).toContain("<SliceLines");
  });

  it("passes every render prop by name", () => {
    const inline = [...sources].flatMap(([name, source]) =>
      [...source.matchAll(RENDER_PROP)]
        .map((match) => match.groups?.["value"] ?? "")
        .filter((value) => !IDENTIFIER.test(value))
        .map(() => name),
    );
    expect(inline).toEqual([]);
  });

  it("never draws outside the worker pool", () => {
    expect(filesMatching(/\bdisableWorkerPool\b/u)).toEqual([]);
  });

  it("holds no state and reads no store", () => {
    expect(filesMatching(/\buse(?:State|Reducer)\b/u)).toEqual([]);
    expect(filesMatching(/\buseReviewStore\b/u)).toEqual([]);
  });
});
