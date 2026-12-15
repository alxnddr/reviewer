import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ReviewLayer } from "../../../shared/review";
import { LayerList } from "@/components/LayerList";
import { createSessionSlice, type ReviewState, type SessionSlice } from "@/stores/review";
import { parsePatch, type PatchFile } from "../../../shared/diff/patch";

const seeded = vi.hoisted(() => ({
  id: "11111111-1111-4111-8111-111111111111",
  slice: null as SessionSlice | null,
}));

vi.mock("@/stores/review", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/stores/review")>();
  const base = actual.useReviewStore.getState();
  return {
    ...actual,
    useReviewStore: <T>(selector: (state: ReviewState) => T): T =>
      selector(
        seeded.slice === null
          ? base
          : { ...base, sessions: { [seeded.id]: seeded.slice }, activeSessionId: seeded.id },
      ),
  };
});

const PATCH = [
  "diff --git a/src/foo.ts b/src/foo.ts",
  "index 1111111..2222222 100644",
  "--- a/src/foo.ts",
  "+++ b/src/foo.ts",
  "@@ -10,3 +10,5 @@",
  " ctx10",
  "-old11",
  "+new11",
  "+new12",
  "+new13",
  " ctx14",
  "",
].join("\n");

const FILES: PatchFile[] = parsePatch(PATCH, "layer-list-test");

const LAYERS: ReviewLayer[] = [
  { id: "parent", label: "Parsing", ranges: [] },
  {
    id: "child",
    label: "Hunk splitting",
    summary: "where the ranges come from",
    ranges: [{ file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 }],
    parent: "parent",
  },
];

function render(activeLayerId: string | null): string {
  seeded.slice = createSessionSlice(
    { id: seeded.id, repo: { path: "/repo", name: "repo" } },
    { diff: { phase: "loaded", loadId: 1, files: FILES }, layers: LAYERS, activeLayerId },
  );
  return renderToStaticMarkup(
    createElement(LayerList, { expanded: true, onToggleExpanded: () => {} }),
  );
}

function rowMarkup(html: string, id: string): string {
  const start = html.indexOf(`data-row-id="${id}"`);
  expect(start).toBeGreaterThan(-1);
  const open = html.lastIndexOf("<", start);
  const next = html.indexOf('data-row-id="', start + 1);
  return html.slice(open, next === -1 ? undefined : html.lastIndexOf("<", next));
}

describe("LayerList row clicks", () => {
  it("puts every row's label inside that row's delegation target", () => {
    const html = render(null);
    expect(rowMarkup(html, "parent")).toContain("Parsing");
    expect(rowMarkup(html, "child")).toContain("Hunk splitting");
  });

  it("keeps the delegation target on the soloed row too", () => {
    const html = render("child");
    const row = rowMarkup(html, "child");
    expect(row).toContain('aria-selected="true"');
    expect(row).toContain("Hunk splitting");
  });
});

const SOURCE = readFileSync(join(__dirname, "LayerList.tsx"), "utf8");

const TREE_ROW = SOURCE.slice(
  SOURCE.indexOf("function TreeRow("),
  SOURCE.indexOf("type LayerListProps"),
);

const TREE_ROW_USE = SOURCE.slice(
  SOURCE.indexOf("<TreeRow"),
  SOURCE.indexOf("/>", SOURCE.indexOf("<TreeRow")),
);

const TREE_CONTAINER = SOURCE.slice(SOURCE.indexOf('role="tree"'), SOURCE.indexOf("<TreeRow"));

describe("LayerList's single click owner", () => {
  it("gives a row no selection handler of its own", () => {
    expect(TREE_ROW).not.toContain("onSelect");
    expect(TREE_ROW_USE).not.toContain("onSelect");
  });

  it("leaves the twisty as the only handler inside a row, and it stops propagating", () => {
    expect([...TREE_ROW.matchAll(/onClick=/gu)]).toHaveLength(1);
    expect(TREE_ROW).toContain("event.stopPropagation()");
  });

  it("gives the delegated handler both halves of the gesture, exclusively", () => {
    expect(TREE_CONTAINER).toContain("rowAtEvent(event.target)");
    expect(TREE_CONTAINER).toMatch(
      /if \(row\.id === activeLayerId\) \{\s*setActiveLayer\(null\);\s*return;\s*\}\s*select\(row\.id\);/u,
    );
  });
});
