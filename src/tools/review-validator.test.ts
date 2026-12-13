import { describe, expect, it } from "vitest";
import type { ReviewArtifact, ReviewLayerDraft } from "../shared/review";
import {
  MULTI_STATUS_PATCH,
  RENAMES_PATCH,
  TWO_FILE_PATCH,
  TWO_HUNKS_PATCH,
  buildManyHunksPatch,
} from "../shared/diff/fixtures";
import {
  DIFF_SLICE_LINE_BUDGET,
  describeProblem,
  describeWarning,
  nearestPlace,
  parseReviewArtifact,
  reviewWarnings,
  validatePlacement,
  type ValidationDeps,
  type ValidationProblem,
  type ValidationReport,
} from "./review-validator";
import { OVERVIEW_WORD_BUDGET } from "./review-words";
import type { DiagramCheckers } from "../shared/diagrams";
import type { HeadFile, HeadLookup } from "../shared/head-file";

/** The artifact as authored — the shape these fixtures write, before the parse fills in
 * `ranges`/`children`. */
type Draft = {
  repo: string;
  base: string;
  head: string;
  patch?: string | undefined;
  overview?: ReviewArtifact["overview"];
  comments?: ReviewArtifact["comments"];
  layers?: ReviewLayerDraft[];
};

function validArtifact(overrides: Partial<Draft> = {}): Draft {
  return {
    repo: "/repo",
    base: "main",
    head: "feature",
    patch: TWO_FILE_PATCH,
    comments: [{ file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13, body: "note" }],
    layers: [
      {
        label: "Rollup",
        summary: "parent",
        children: [
          {
            label: "Leaf",
            summary: "child",
            // A resolving link plus an inert code span: only the broken-link case is a
            // problem, so the code span must not be flagged.
            description: "Touches [bar](src/bar.ts) via `helper`.",
            ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
          },
        ],
      },
    ],
    ...overrides,
  };
}

function kinds(problems: ValidationProblem[]): string[] {
  return problems.map((problem) => problem.kind);
}

/** Parse the untrusted bytes, then place every anchor against the artifact's own embedded
 * patch — the frozen path the CLI takes for an imported artifact that still carries one, and
 * the exact composition (`parseReviewArtifact` + `validatePlacement`) the refs-only path runs
 * against a re-derived diff. Collapses the two steps into one `{ ok }` report so each case
 * asserts the same shape the app anchors against. */
function validate(bytes: string): ValidationReport {
  const parsed = parseReviewArtifact(bytes);
  if (!parsed.ok) {
    return { ok: false, problems: parsed.problems };
  }
  const problems = validatePlacement(parsed.artifact, parsed.artifact.patch ?? "");
  return problems.length === 0 ? { ok: true } : { ok: false, problems };
}

describe("nearestPlace: the one place a missed anchor most likely meant", () => {
  const at = (startLine: number, endLine: number, side: "additions" | "deletions" = "additions") =>
    ({ file: "a.ts", side, startLine, endLine }) as const;
  const hunks = [
    { startLine: 10, endLine: 14 },
    { startLine: 30, endLine: 40 },
  ];

  it("cuts a range that runs past a hunk's edge to its lines inside it", () => {
    expect(nearestPlace(at(12, 20), hunks)).toEqual({ anchor: at(12, 14), fit: "inside" });
  });

  it("takes the hunk sharing the most lines when a range straddles two", () => {
    expect(nearestPlace(at(13, 33), hunks)).toEqual({ anchor: at(30, 33), fit: "inside" });
  });

  it("offers the nearest hunk whole when the range overlaps none, on the range's side", () => {
    expect(nearestPlace(at(18, 19, "deletions"), hunks)).toEqual({
      anchor: at(10, 14, "deletions"),
      fit: "extent",
    });
    expect(nearestPlace(at(25, 26), hunks)?.anchor).toEqual(at(30, 40));
  });

  it("offers nothing on a side with no hunk", () => {
    expect(nearestPlace(at(1, 2), [])).toBeNull();
  });
});

describe("parseReviewArtifact, on a key the review has no place for", () => {
  // The app opens this artifact and says it left `focus` and `visual` out
  // (`shared/review.test.ts`); the gate `rvw emit` and `rvw check` run still refuses it, so an
  // author's typo is an error they see, never a field the reader is told was dropped.
  it("refuses a layer's unknown keys, as the guided build wrote them", () => {
    const guidedLayer = {
      label: "Leaf",
      ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
      focus: { file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 },
      visual: { kind: "flow" },
    };
    const artifact = { ...validArtifact(), layers: [guidedLayer] };

    expect(parseReviewArtifact(JSON.stringify(artifact))).toEqual({
      ok: false,
      problems: [
        { kind: "schema", path: "layers[0]", message: 'Unrecognized keys: "focus", "visual"' },
      ],
    });
  });
});

describe("parseReviewArtifact, on a file nested deeper than any review", () => {
  // zod's parse follows `children` by recursion and ran out of stack on an outline 10000 deep,
  // so the parse threw where this function promises a problem. The depth is checked first.
  it("reports the depth as a problem instead of throwing", () => {
    const levels = 10_000;
    const outline = `${'{"label":"Group","children":['.repeat(levels)}{"label":"Leaf"}${"]}".repeat(levels)}`;
    const bytes = JSON.stringify({ ...validArtifact(), layers: "OUTLINE" }).replace(
      '"OUTLINE"',
      `[${outline}]`,
    );

    expect(parseReviewArtifact(bytes)).toEqual({
      ok: false,
      problems: [
        {
          kind: "schema",
          path: "",
          message: "The file nests more than 100 levels deep, and no review does.",
        },
      ],
    });
  });
});

describe("parseReviewArtifact + validatePlacement", () => {
  it("returns ok for an artifact whose every anchor places and every link resolves", () => {
    expect(validate(JSON.stringify(validArtifact()))).toEqual({ ok: true });
  });

  it("flags a comment range outside any hunk and a comment on an absent file with exact locators", () => {
    const artifact = validArtifact({
      comments: [
        { file: "src/foo.ts", side: "additions", startLine: 50, endLine: 50, body: "drifted" },
        { file: "src/gone.ts", side: "additions", startLine: 1, endLine: 1, body: "absent" },
      ],
    });

    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems).toContainEqual({
      kind: "commentAnchorOutdated",
      anchor: { file: "src/foo.ts", side: "additions", startLine: 50, endLine: 50 },
      nearestHunks: [{ startLine: 10, endLine: 14 }],
    });
    expect(report.problems).toContainEqual({
      kind: "commentFileAbsent",
      anchor: { file: "src/gone.ts", side: "additions", startLine: 1, endLine: 1 },
    });
  });

  it("agrees with the app that a range across a hunk boundary does not place, but each half does", () => {
    // Both sides of one rule: the gate runs the app's own `resolveAnchor`, so a range
    // spanning the collapsed context between two hunks — the range the surface's `+`
    // clamps away rather than author — is refused here too, while the two halves it
    // clamps to place. An agent hears about it before handing the review over, instead
    // of the reader finding the comment pinned to the file header.
    const artifact = validArtifact({
      patch: TWO_HUNKS_PATCH,
      comments: [
        { file: "src/two-hunks.txt", side: "additions", startLine: 5, endLine: 28, body: "note" },
      ],
      layers: [
        {
          label: "Both hunks",
          summary: "one range per hunk",
          ranges: [
            { file: "src/two-hunks.txt", side: "additions", startLine: 5, endLine: 6 },
            { file: "src/two-hunks.txt", side: "additions", startLine: 27, endLine: 28 },
          ],
        },
      ],
    });

    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems).toEqual([
      {
        kind: "commentAnchorOutdated",
        anchor: { file: "src/two-hunks.txt", side: "additions", startLine: 5, endLine: 28 },
        // Both halves it would place in, which is the whole fix: split it or pick one.
        nearestHunks: [
          { startLine: 1, endLine: 6 },
          { startLine: 27, endLine: 33 },
        ],
      },
    ]);
  });

  it("places a comment authored before a rename, and still fails a layer range on the old path", () => {
    // The app hosts the comment on the renamed file (deletions are old-file
    // coordinates, so the anchor is untouched by the rename) — the gate must agree.
    // A layer range on the same old path is a different story: the app's layer scroll
    // only finds a file by its current path, so passing it would green-light a
    // walkthrough stop the reader cannot reach.
    const artifact = validArtifact({
      patch: RENAMES_PATCH,
      comments: [
        { file: "src/old-edit.txt", side: "deletions", startLine: 2, endLine: 2, body: "note" },
      ],
      layers: [
        {
          label: "Rename",
          summary: "moved it",
          ranges: [{ file: "src/old-edit.txt", side: "deletions", startLine: 2, endLine: 2 }],
        },
      ],
    });

    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(kinds(report.problems)).toEqual(["layerRangeOutdated"]);
  });

  it("flags an unresolved description link by ordinal, leaving a parent rollup's empty ranges valid", () => {
    const artifact = validArtifact({
      layers: [
        {
          label: "Rollup",
          summary: "parent",
          children: [
            {
              label: "Leaf",
              summary: "child",
              description: "See [ghost](does/not/exist.ts).",
              ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
            },
          ],
        },
      ],
    });

    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems).toEqual([
      {
        kind: "unresolvedLink",
        site: { at: "layer", layer: "1.1" },
        label: "ghost",
        url: "does/not/exist.ts",
        path: "does/not/exist.ts",
      },
    ]);
  });

  it("quotes a dead reference as written, line suffix and side included", () => {
    const artifact = validArtifact({
      overview: {
        title: "Tour",
        body: "See [x](readme.md:250) and [y](src/gone.ts:3-4@deletions).",
      },
    });
    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems.map(describeProblem)).toEqual([
      "overview body links [x](readme.md:250) — readme.md is not in the diff",
      "overview body links [y](src/gone.ts:3-4@deletions) — src/gone.ts is not in the diff",
    ]);
  });

  it("holds the overview's prose to the same dead-link rule as a layer description", () => {
    const artifact = validArtifact({
      overview: {
        title: "Tour",
        body: "Starts in [foo](src/foo.ts), then [nowhere](src/gone.ts).",
      },
    });

    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    // Only the unresolved one is a problem: the link that names a file in the diff
    // renders as a live chip and passes.
    expect(report.problems).toEqual([
      {
        kind: "unresolvedLink",
        site: { at: "overview" },
        label: "nowhere",
        url: "src/gone.ts",
        path: "src/gone.ts",
      },
    ]);
  });

  it("passes an overview whose every reference resolves", () => {
    const artifact = validArtifact({
      overview: { title: "Tour", body: "Read [foo](src/foo.ts) first; `src/bar.ts` follows." },
    });

    expect(validate(JSON.stringify(artifact)).ok).toBe(true);
  });

  // The whole point of gating a line reference: it is the one "related location" that is
  // proven to exist in the change, on both sides, by the same resolver a comment uses.
  it("passes a line reference that places, on either side", () => {
    const artifact = validArtifact({
      overview: {
        title: "Tour",
        body: "Produced in [one](src/foo.ts:11-13), was [there](src/foo.ts:11@deletions).",
      },
    });

    expect(validate(JSON.stringify(artifact)).ok).toBe(true);
  });

  it("flags a line reference whose range no hunk covers, with a comment's own locator", () => {
    const artifact = validArtifact({
      overview: { title: "Tour", body: "The caller in [foo](src/foo.ts:50-51) never awaits it." },
    });

    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems).toEqual([
      {
        kind: "referenceOutdated",
        site: { at: "overview" },
        anchor: { file: "src/foo.ts", side: "additions", startLine: 50, endLine: 51 },
        nearestHunks: [{ startLine: 10, endLine: 14 }],
      },
    ]);
  });

  // The file is in the diff, so the old reading — the suffix as part of the filename —
  // would have reported a missing file the author never named.
  it("flags a suffix that is not a line range as malformed, naming it as written", () => {
    const artifact = validArtifact({
      layers: [
        {
          label: "Leaf",
          summary: "child",
          description: "See [the caller](src/bar.ts:forty).",
          ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
        },
      ],
    });

    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems).toEqual([
      {
        kind: "malformedReference",
        site: { at: "layer", layer: "1" },
        label: "the caller",
        url: "src/bar.ts:forty",
        why: "suffix",
      },
    ]);
  });

  // Only an inline `[label](path)` is a reference the gate checks and the postable rewrite
  // replaces, so a path behind a definition would pass both and post as a broken link. The form
  // is refused at every prose site, whichever way the definition is used.
  it("refuses a reference-style definition to a path, in every prose site", () => {
    const anchor = { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 } as const;
    const artifact = validArtifact({
      overview: {
        title: "Tour",
        body: "See [x][r] and [docs][].\n\n[r]: src/foo.ts:11\n[docs]: https://example.com",
      },
      comments: [
        { ...anchor, body: "note", postable: "See [src/foo.ts][].\n\n[src/foo.ts]: src/foo.ts" },
      ],
      layers: [
        {
          label: "Leaf",
          description: "See [lbl].\n\n[lbl]: src/gone.ts:x",
          ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
        },
      ],
    });

    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    // The web definition is no reference and passes; each path one is refused as a form.
    expect(report.problems).toEqual([
      {
        kind: "malformedReference",
        site: { at: "overview" },
        label: "r",
        url: "src/foo.ts:11",
        why: "definition",
      },
      {
        kind: "malformedReference",
        site: { at: "comment", anchor },
        label: "src/foo.ts",
        url: "src/foo.ts",
        why: "definition",
      },
      {
        kind: "malformedReference",
        site: { at: "layer", layer: "1" },
        label: "lbl",
        url: "src/gone.ts:x",
        why: "definition",
      },
    ]);
    expect(describeProblem(report.problems[0]!)).toBe(
      "overview body defines [r]: src/foo.ts:11 — write the reference inline: [label](path:lines)",
    );
  });

  // `postable` is the one comment prose the gate reads: once posted, a dead reference there is
  // a broken link on the code host rather than a muted chip in the app.
  it("holds a comment's postable to the reference rules, located by the comment's anchor", () => {
    const anchor = { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 } as const;
    const artifact = validArtifact({
      comments: [
        {
          ...anchor,
          body: "A [dead chip](src/gone.ts) in the body is the reader's to see past.",
          postable:
            "See [foo](src/foo.ts:11), [nowhere](src/gone.ts), [far](src/foo.ts:50) and [typo](src/foo.ts:x).",
        },
      ],
    });

    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    const site = { at: "comment", anchor };
    expect(report.problems).toEqual([
      { kind: "malformedReference", site, label: "typo", url: "src/foo.ts:x", why: "suffix" },
      { kind: "unresolvedLink", site, label: "nowhere", url: "src/gone.ts", path: "src/gone.ts" },
      {
        kind: "referenceOutdated",
        site,
        anchor: { file: "src/foo.ts", side: "additions", startLine: 50, endLine: 50 },
        nearestHunks: [{ startLine: 10, endLine: 14 }],
      },
    ]);
    expect(report.problems.map(describeProblem)).toEqual([
      "postable of the comment at src/foo.ts additions 11-13 links [typo](src/foo.ts:x) — a line reference reads path:12, path:12-20 or path:12-20@deletions",
      "postable of the comment at src/foo.ts additions 11-13 links [nowhere](src/gone.ts) — src/gone.ts is not in the diff",
      "postable of the comment at src/foo.ts additions 11-13 references a line range that does not place in the diff: src/foo.ts additions 50-50 — it must sit inside one hunk; nearest on that side: 10-14; did you mean `src/foo.ts:10-14` (hunk extent)",
    ]);
  });

  it("passes a postable whose every reference resolves, and a comment with none", () => {
    const artifact = validArtifact({
      comments: [
        {
          file: "src/foo.ts",
          side: "additions",
          startLine: 11,
          endLine: 13,
          body: "note",
          postable: "Could [this](src/foo.ts:11-13) await [the helper](src/bar.ts)?",
        },
        { file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2, body: "no postable" },
      ],
    });

    expect(validate(JSON.stringify(artifact)).ok).toBe(true);
  });

  it("flags a layer range outside any hunk and a layer range on an absent file as layerRangeOutdated", () => {
    const artifact = validArtifact({
      layers: [
        {
          label: "Drifted",
          summary: "range past the hunk",
          ranges: [{ file: "src/foo.ts", side: "additions", startLine: 90, endLine: 90 }],
        },
        {
          label: "Absent",
          summary: "range on a file not in the diff",
          ranges: [{ file: "src/gone.ts", side: "additions", startLine: 1, endLine: 1 }],
        },
      ],
    });

    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    // A file absent from the patch funnels through the same `null` fileDiff path as an
    // out-of-hunk range, so both surface as layerRangeOutdated at the layer's ordinal.
    expect(report.problems).toContainEqual({
      kind: "layerRangeOutdated",
      layer: "1",
      range: 1,
      anchor: { file: "src/foo.ts", side: "additions", startLine: 90, endLine: 90 },
      nearestHunks: [{ startLine: 10, endLine: 14 }],
    });
    expect(report.problems).toContainEqual({
      kind: "layerRangeOutdated",
      layer: "2",
      range: 1,
      anchor: { file: "src/gone.ts", side: "additions", startLine: 1, endLine: 1 },
      nearestHunks: null,
    });
  });

  it("names a nested layer by its ordinal path, the section number the reader will see", () => {
    const artifact = validArtifact({
      layers: [
        {
          label: "First",
          ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
        },
        {
          label: "Second",
          children: [
            {
              label: "A",
              ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
            },
            {
              label: "B",
              ranges: [{ file: "src/foo.ts", side: "additions", startLine: 90, endLine: 90 }],
            },
          ],
        },
      ],
    });

    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems).toEqual([
      {
        kind: "layerRangeOutdated",
        layer: "2.2",
        range: 1,
        anchor: { file: "src/foo.ts", side: "additions", startLine: 90, endLine: 90 },
        nearestHunks: [{ startLine: 10, endLine: 14 }],
      },
    ]);
  });

  // The hint is the part of a refusal that saves a round trip: without it the author's next
  // call is `rvw diff`, to read off numbers the gate was already holding.
  it("says where a misplaced anchor would place, so the fix needs no second look at the diff", () => {
    const artifact = validArtifact({
      patch: TWO_HUNKS_PATCH,
      comments: [
        { file: "src/two-hunks.txt", side: "additions", startLine: 5, endLine: 28, body: "note" },
      ],
      layers: [],
    });
    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems.map(describeProblem)).toEqual([
      "comment anchor does not place in the diff: src/two-hunks.txt additions 5-28 — it must sit inside one hunk; nearest on that side: 1-6, 27-33; did you mean `src/two-hunks.txt:5-6` (its lines inside the nearest hunk)",
    ]);
  });

  it("names only the hunks nearest the authored lines, in file order, however many the file has", () => {
    const artifact = validArtifact({
      patch: buildManyHunksPatch(40),
      comments: [
        { file: "src/many-hunks.ts", side: "additions", startLine: 401, endLine: 402, body: "n" },
      ],
      layers: [],
    });
    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    // Hunks sit at 10, 30, 50…; the four nearest 401-402 are 370, 390, 410 and 430.
    expect(report.problems).toEqual([
      {
        kind: "commentAnchorOutdated",
        anchor: { file: "src/many-hunks.ts", side: "additions", startLine: 401, endLine: 402 },
        nearestHunks: [370, 390, 410, 430].map((line) => ({ startLine: line, endLine: line })),
      },
    ]);
  });

  it("tells a file with nothing on that side, and a file that is not there, from a wrong line", () => {
    const artifact = validArtifact({
      patch: MULTI_STATUS_PATCH,
      comments: [],
      layers: [
        {
          label: "Removed",
          ranges: [
            { file: "doomed.txt", side: "additions", startLine: 1, endLine: 1 },
            { file: "never.txt", side: "additions", startLine: 1, endLine: 1 },
          ],
        },
      ],
    });
    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems.map(describeProblem)).toEqual([
      "layer 1, range 1 does not place in the diff: doomed.txt additions 1-1 — that file has no hunk on that side",
      "layer 1, range 2 does not place in the diff: never.txt additions 1-1 — that file is not in the diff",
    ]);
  });

  it("reports non-JSON bytes as a typed problem without throwing", () => {
    const report = validate("}{ not json");
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(kinds(report.problems)).toEqual(["invalidJson"]);
  });

  it("reports a bad side enum as a schema problem on the offending path without throwing", () => {
    const artifact = {
      ...validArtifact(),
      comments: [{ file: "src/foo.ts", side: "old", startLine: 11, endLine: 13, body: "bad" }],
    };
    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems).toContainEqual(
      expect.objectContaining({ kind: "schema", path: "comments[0].side" }),
    );
  });

  it("reports a descending range as a schema problem, at the endLine that has to change", () => {
    // A valid side isolates the range refine: `side: "old"` would fail the enum first
    // and short-circuit before `rangeIsAscending` ever runs (review.ts), so this is the
    // only fixture that proves a descending range is rejected on its own.
    const artifact = {
      ...validArtifact(),
      comments: [
        { file: "src/foo.ts", side: "additions", startLine: 13, endLine: 11, body: "bad" },
      ],
    };
    const report = validate(JSON.stringify(artifact));
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems).toContainEqual(
      expect.objectContaining({ kind: "schema", path: "comments[0].endLine" }),
    );
  });

  it("reports a diff with no changes as the missing-patch problem", () => {
    // A patch that parses to no file has no diff to place anchors against; an absent one
    // (JSON.stringify drops the `undefined`) takes the same route.
    expect(validate(JSON.stringify({ ...validArtifact(), patch: undefined }))).toEqual({
      ok: false,
      problems: [{ kind: "missingPatch" }],
    });
  });
});

// What is left of the outline contract once `children` carries the shape: a depth the
// reader can follow, and every layer reaching some code. Dangling parents, cycles, and a
// mis-ordered array are gone — nesting cannot express them.
describe("the outline contract", () => {
  const group = (label: string, children: ReviewLayerDraft[] = []): ReviewLayerDraft => ({
    label,
    summary: "a theme",
    children,
  });
  const stop = (label = "Child", children: ReviewLayerDraft[] = []): ReviewLayerDraft => ({
    label,
    summary: "the code",
    ranges: [{ file: "src/bar.ts", side: "additions" as const, startLine: 2, endLine: 2 }],
    children,
  });

  const problemsFor = (layers: ReviewLayerDraft[]): ValidationProblem[] => {
    const report = validate(JSON.stringify(validArtifact({ layers })));
    return report.ok ? [] : report.problems;
  };

  it("accepts a nested tree", () => {
    expect(problemsFor([group("Group", [group("Inner", [stop()])]), stop("After")])).toEqual([]);
  });

  it("accepts a parent that carries ranges of its own — extent is own plus descendants'", () => {
    expect(problemsFor([stop("Parent", [stop()])])).toEqual([]);
  });

  it("refuses nesting past the depth cap, naming the shallowest offender once per chain", () => {
    // Eight levels: five legal, then three that are not. One authoring mistake reads as one
    // problem — the first layer past the cap — rather than one per layer below it, which
    // would hand an agent the same fix three times over.
    const chain = group("l1", [
      group("l2", [
        group("l3", [group("l4", [group("l5", [group("l6", [group("l7", [stop("l8")])])])])]),
      ]),
    ]);
    expect(problemsFor([chain])).toEqual([
      { kind: "nestingTooDeep", layer: "1.1.1.1.1.1", depth: 6 },
    ]);

    // Once per *chain*, not once per outline: a layer that branches below the cap is two
    // separate things to unnest, and an agent told about only the first would have to re-run
    // the gate to discover the second.
    const branching = group("l1", [
      group("l2", [group("l3", [group("l4", [group("l5", [stop("l6a"), stop("l6b")])])])]),
    ]);
    expect(problemsFor([branching])).toEqual([
      { kind: "nestingTooDeep", layer: "1.1.1.1.1.1", depth: 6 },
      { kind: "nestingTooDeep", layer: "1.1.1.1.1.2", depth: 6 },
    ]);
  });

  it("refuses a layer that reaches no code at all, at any depth", () => {
    // A range-less layer is fine when something under it has ranges; alone it is an
    // outline entry with no review behind it.
    expect(problemsFor([group("Group", [stop()])])).toEqual([]);
    expect(problemsFor([group("Group"), stop("Elsewhere")])).toContainEqual({
      kind: "layerWalksNothing",
      layer: "1",
    });
    expect(problemsFor([group("Group", [group("Inner")]), stop("Elsewhere")])).toContainEqual({
      kind: "layerWalksNothing",
      layer: "1.1",
    });
  });
});

describe("the overview's because and about", () => {
  const BECAUSE = "One bug drops an upload when the worker restarts.";
  const problemsFor = (overview: ReviewArtifact["overview"]): ValidationProblem[] => {
    const report = validate(JSON.stringify(validArtifact({ overview })));
    return report.ok ? [] : report.problems;
  };

  it("passes a because beside its verdict, and an about alone", () => {
    expect(
      problemsFor({
        title: "T",
        body: "Body.",
        verdict: "caution",
        because: BECAUSE,
        about: "Retries back off, and see [nope](missing.ts) — not read as a link here.",
      }),
    ).toEqual([]);
    expect(problemsFor({ title: "T", body: "Body.", about: "What it does." })).toEqual([]);
  });

  it("refuses a because with no verdict to give the reason for, in a sentence that says the fix", () => {
    const problems = problemsFor({ title: "T", body: "Body.", because: BECAUSE });
    expect(problems).toEqual([{ kind: "becauseWithoutVerdict" }]);
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "the overview's because is the reason for a verdict, and it has none — set verdict, or remove because",
    ]);
  });

  it("refuses a value the schema refuses, by its path", () => {
    const report = validate(
      JSON.stringify(
        validArtifact({
          overview: { title: "T", body: "Body.", verdict: "ready", about: "a\nb" },
        }),
      ),
    );
    expect(report.ok ? [] : report.problems).toEqual([
      { kind: "schema", path: "overview.about", message: "one line: it holds a line break" },
    ]);
  });
});

describe("the document tier", () => {
  /** The problems a draft's overview body and one layer's description raise. */
  function problemsOf(body: string, description?: string): ValidationProblem[] {
    const artifact = validArtifact({
      overview: { title: "Tour", body },
      layers: [
        {
          label: "Leaf",
          ...(description === undefined ? {} : { description }),
          ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
        },
      ],
    });
    const report = validate(JSON.stringify(artifact));
    return report.ok ? [] : report.problems;
  }

  it("passes a catalog tag holding markdown and a live reference, in either field", () => {
    const callout = '<Callout tone="risk">\nResumes from [the ack](src/foo.ts:11).\n</Callout>';
    expect(problemsOf(`Intro.\n\n${callout}`, callout)).toEqual([]);
  });

  it("checks a reference inside a tag like any other", () => {
    expect(problemsOf("<Callout>\nSee [gone](src/gone.ts).\n</Callout>")).toEqual([
      {
        kind: "unresolvedLink",
        site: { at: "overview" },
        label: "gone",
        url: "src/gone.ts",
        path: "src/gone.ts",
      },
    ]);
  });

  it("locates a field that does not parse by line and column within that field", () => {
    const problems = problemsOf("One.\n\nA list of Array<string> values.", "Fine.\n\n<br>");
    expect(problems).toEqual([
      expect.objectContaining({
        kind: "documentSyntax",
        site: { at: "overview" },
        line: 3,
        column: 16,
      }),
      expect.objectContaining({
        kind: "documentSyntax",
        site: { at: "layer", layer: "1" },
        line: 3,
        column: 1,
      }),
    ]);
    const [first] = problems;
    expect(first === undefined ? "" : describeProblem(first)).toMatch(
      /^overview body 3:16 does not parse: .* — in this prose `<` opens a component tag/u,
    );
  });

  it("gives a generic type or a comparison in running text the backtick hint, whatever state the tokenizer failed in", () => {
    // Each fails in a different tokenizer state: inside a name (`,`), as an unclosed
    // PascalCase tag, at the end of the text inside an attribute name.
    for (const body of ["Use Map<string, number> here.", "Use Array<Foo> here.", "if a<b then"]) {
      const [problem] = problemsOf(body);
      expect(problem?.kind).toBe("documentSyntax");
      expect(problem === undefined ? "" : describeProblem(problem)).toContain(
        "in this prose `<` opens a component tag: put code in backticks",
      );
    }
  });

  it("tells an author whose apostrophe ended a single-quoted value how to write one", () => {
    for (const body of [
      "<Diff at='src/foo.ts:11' title='the parser's fallback' />",
      "<Diff at='src/foo.ts:11' title='it\\'s' />",
    ]) {
      const [problem] = problemsOf(body);
      expect(problem?.kind).toBe("documentSyntax");
      const sentence = problem === undefined ? "" : describeProblem(problem);
      expect(sentence).toContain("write an apostrophe as &apos;");
      expect(sentence).not.toContain("put code in backticks");
    }
  });

  it("tells an author who left a catalog tag open to close it, not to backtick it", () => {
    const [problem] = problemsOf("<Callout tone='risk'>\nNever closed.");
    const sentence = problem === undefined ? "" : describeProblem(problem);
    expect(sentence).toContain("close it with </Callout>");
    expect(sentence).not.toContain("put code in backticks");
  });

  it("still checks the references of a field that does not parse, as the fallback reads them", () => {
    expect(kinds(problemsOf("A <b>stray tag and [gone](src/gone.ts)."))).toEqual([
      "documentSyntax",
      "unresolvedLink",
    ]);
  });

  it("refuses a tag the catalog would not draw, located where it opens, with its fix", () => {
    const problems = problemsOf(
      [
        "Intro.",
        "",
        "<Timeline>x</Timeline>",
        "",
        "<kbd>K</kbd> and <Callout tone={risk}>y</Callout>",
        "",
        '<Callout tone="danger" style="color: red">',
        "z",
        "</Callout>",
      ].join("\n"),
    );
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 3:1 <Timeline> is not a component — `rvw components` lists the ones there are",
      "overview body 5:1 <kbd> is HTML, which this prose does not take — write markdown, or a component from `rvw components`; a literal < goes in backticks or as \\<",
      "overview body 5:18 <Callout> tone={…} is an expression; attribute values are quoted strings: tone=\"…\" (or '…' inside a JSON string)",
      "overview body 7:1 <Callout> takes no style — components carry no class or style; the app draws them",
    ]);
  });

  it("refuses a block tag written inside a sentence", () => {
    expect(problemsOf("Some text <Callout>aside</Callout> more.")).toEqual([
      {
        kind: "documentTag",
        site: { at: "overview" },
        line: 1,
        column: 11,
        tag: "Callout",
        issue: { kind: "placement", expected: "block" },
      },
    ]);
  });

  it("names a bad attribute value", () => {
    const [problem] = problemsOf('<Callout tone="danger">\nx\n</Callout>');
    expect(problem === undefined ? "" : describeProblem(problem)).toMatch(
      /^overview body 1:1 <Callout> tone: /u,
    );
  });

  it("passes a <Diff> whose range sits inside one hunk, in either field and inside a list", () => {
    // TWO_FILE_PATCH: src/foo.ts new lines 10–14 (one hunk), old lines 10–12.
    const slice = "<Diff at='src/foo.ts:11-13' title='The three new lines' />";
    const listed = "1. The change itself\n   <Diff at='src/foo.ts:11@deletions' />";
    expect(problemsOf(`Intro.\n\n${slice}\n\n${listed}`, slice)).toEqual([]);
  });

  it("refuses a <Diff> range no hunk covers, with the hunks it could take", () => {
    const problems = problemsOf("Intro.\n\n<Diff at='src/foo.ts:2-12' />");
    expect(problems).toEqual([
      {
        kind: "tagLocationOutdated",
        site: { at: "overview" },
        line: 3,
        column: 1,
        tag: "Diff",
        attribute: "at",
        anchor: { file: "src/foo.ts", side: "additions", startLine: 2, endLine: 12 },
        nearestHunks: [{ startLine: 10, endLine: 14 }],
      },
    ]);
    const [problem] = problems;
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "overview body 3:1 <Diff> at does not place in the diff: src/foo.ts additions 2-12 — it must sit inside one hunk; nearest on that side: 10-14; did you mean `src/foo.ts:10-12` (its lines inside the nearest hunk)",
    );
  });

  it("refuses a <Diff> on a file the diff does not carry, as a different fix", () => {
    const [problem] = problemsOf("Text.", "<Diff at='src/gone.ts:1-3' />");
    expect(problem).toMatchObject({
      kind: "tagLocationOutdated",
      site: { at: "layer", layer: "1" },
      nearestHunks: null,
    });
    expect(problem === undefined ? "" : describeProblem(problem)).toContain(
      "— that file is not in the diff",
    );
  });

  it("does not place the location of a <Diff> the catalog already refused", () => {
    // A slice with content is one problem — the content — not two.
    expect(kinds(problemsOf("<Diff at='src/gone.ts:1'>\nx\n</Diff>"))).toEqual(["documentTag"]);
  });

  it("leaves a comment's postable plain markdown — a tag there is not a tag", () => {
    const artifact = validArtifact({
      comments: [
        {
          file: "src/foo.ts",
          side: "additions",
          startLine: 11,
          endLine: 13,
          body: "Uses Array<string> <br> freely.",
          postable: "Returns `Array<string>`; see <Callout>x</Callout>.",
        },
      ],
    });
    expect(validate(JSON.stringify(artifact))).toEqual({ ok: true });
  });
});

describe("reviewWarnings", () => {
  function artifactWith(body: string): ReviewArtifact {
    const parsed = parseReviewArtifact(
      JSON.stringify(validArtifact({ overview: { title: "Tour", body } })),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    return parsed.artifact;
  }

  it("says nothing about an overview inside its budget", () => {
    expect(reviewWarnings(artifactWith("A short overview."))).toEqual([]);
    expect(reviewWarnings({ ...artifactWith("x"), overview: undefined })).toEqual([]);
  });

  it("warns about an overview past its budget, counting prose and not code", () => {
    const prose = Array.from({ length: OVERVIEW_WORD_BUDGET + 5 }, () => "word").join(" ");
    expect(reviewWarnings(artifactWith(prose))).toEqual([
      { kind: "overviewLong", words: OVERVIEW_WORD_BUDGET + 5, budget: OVERVIEW_WORD_BUDGET },
    ]);
    const fence = "```\n" + Array.from({ length: 600 }, () => "code").join(" ") + "\n```";
    expect(reviewWarnings(artifactWith(`Two words.\n\n${fence}`))).toEqual([]);
    const [warning] = reviewWarnings(artifactWith(prose));
    expect(warning === undefined ? "" : describeWarning(warning)).toContain(
      `is ${OVERVIEW_WORD_BUDGET + 5} words`,
    );
  });

  it("warns about a <Diff> slice longer than a figure, located in its field", () => {
    const long = `<Diff at='src/foo.ts:1-${DIFF_SLICE_LINE_BUDGET + 1}' />`;
    const short = `<Diff at='src/foo.ts:1-${DIFF_SLICE_LINE_BUDGET}' />`;
    const parsed = parseReviewArtifact(
      JSON.stringify(
        validArtifact({
          overview: { title: "Tour", body: `Intro.\n\n${long}\n\n${short}` },
          layers: [
            {
              label: "Leaf",
              description: long,
              ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
            },
          ],
        }),
      ),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    const warnings = reviewWarnings(parsed.artifact);
    expect(warnings).toEqual([
      {
        kind: "sliceLong",
        tag: "Diff",
        site: { at: "overview" },
        line: 3,
        column: 1,
        lines: DIFF_SLICE_LINE_BUDGET + 1,
        budget: DIFF_SLICE_LINE_BUDGET,
      },
      expect.objectContaining({
        kind: "sliceLong",
        tag: "Diff",
        site: { at: "layer", layer: "1" },
      }),
    ]);
    const [warning] = warnings;
    expect(warning === undefined ? "" : describeWarning(warning)).toContain(
      `overview body 3:1 <Diff> shows ${DIFF_SLICE_LINE_BUDGET + 1} lines — past about ${DIFF_SLICE_LINE_BUDGET}`,
    );
  });

  it("says what it counted, and that the budget is a default a prompt may exceed", () => {
    const prose = Array.from({ length: OVERVIEW_WORD_BUDGET + 1 }, () => "word").join(" ");
    const [warning] = reviewWarnings(artifactWith(prose));
    const sentence = warning === undefined ? "" : describeWarning(warning);
    expect(sentence).toContain("paragraphs, list items and callout text");
    expect(sentence).toContain("not headings, tables, code");
    expect(sentence).toContain("a prompt that asks for a longer overview may exceed it");
  });

  it("does not warn about words in headings and tables, which are not counted", () => {
    const heading = `# ${Array.from({ length: OVERVIEW_WORD_BUDGET + 5 }, () => "h").join(" ")}`;
    const row = Array.from({ length: OVERVIEW_WORD_BUDGET + 5 }, () => "cell").join(" ");
    expect(reviewWarnings(artifactWith(`${heading}\n\n| a |\n|---|\n| ${row} |`))).toEqual([]);
  });
});

describe("diagram fences", () => {
  /** A stand-in drawer: refuses a source holding `bad` (at the line it is on, or nowhere for
   * `bad!`), and otherwise finds a hand-written colour on every line holding `#`. The validator
   * only routes verdicts, so what it is tested with is a drawer whose verdicts are obvious. */
  const diagrams: DiagramCheckers = {
    reladraw: (source) => {
      const lines = source.split("\n");
      if (source.includes("bad!")) {
        return { ok: false, line: null, message: "no line" };
      }
      const bad = lines.findIndex((line) => line.includes("bad"));
      if (bad !== -1) {
        return { ok: false, line: bad + 1, message: "cannot draw" };
      }
      return {
        ok: true,
        findings: lines.flatMap((line, index) =>
          line.includes("#")
            ? [{ kind: "color" as const, line: index + 1, key: "fill", value: "#f0f" }]
            : [],
        ),
      };
    },
  };

  function artifactWith(body: string, description?: string): ReviewArtifact {
    const parsed = parseReviewArtifact(
      JSON.stringify(
        validArtifact({
          overview: { title: "Tour", body },
          layers: [
            {
              label: "Leaf",
              ...(description === undefined ? {} : { description }),
              ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
            },
          ],
        }),
      ),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    return parsed.artifact;
  }

  const problemsOf = (artifact: ReviewArtifact, deps?: ValidationDeps) =>
    validatePlacement(artifact, artifact.patch ?? "", deps ?? { diagrams });

  it("refuses a fence its drawer cannot draw, at the source line counted from the fence", () => {
    const body = "Intro.\n\n```reladraw\nnode a\nnode bad\n```";
    expect(problemsOf(artifactWith(body))).toEqual([
      {
        kind: "diagramInvalid",
        site: { at: "overview" },
        line: 5,
        column: 1,
        language: "reladraw",
        message: "cannot draw",
      },
    ]);
  });

  it("locates a failure that names no line at the fence, in a layer description too", () => {
    const [problem] = problemsOf(artifactWith("Fine.", "- item\n\n  ```reladraw\n  bad!\n  ```"));
    expect(problem).toEqual({
      kind: "diagramInvalid",
      site: { at: "layer", layer: "1" },
      line: 3,
      column: 3,
      language: "reladraw",
      message: "no line",
    });
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "layer 1 description 3:3 the reladraw diagram does not draw: no line",
    );
  });

  it("gates nothing it has no drawer for — mermaid, or everything when no deps are passed", () => {
    expect(problemsOf(artifactWith("```reladraw\nbad\n```"), {})).toEqual([]);
    expect(problemsOf(artifactWith("```mermaid\nbad\n```"))).toEqual([]);
    expect(problemsOf(artifactWith("```ts\nbad\n```"))).toEqual([]);
  });

  it("still checks the diagrams of a field that does not parse, as the fallback draws them", () => {
    const problems = problemsOf(artifactWith("a <b\n\n```reladraw\nbad\n```"));
    expect(kinds(problems)).toEqual(["documentSyntax", "diagramInvalid"]);
  });

  it("turns what a drawn diagram's drawer finds into located warnings, never problems", () => {
    const artifact = artifactWith("Intro.\n\n```Reladraw\nnode a\nnode b #\n```");
    expect(problemsOf(artifact)).toEqual([]);
    const warnings = reviewWarnings(artifact, { diagrams });
    expect(warnings).toEqual([
      {
        kind: "diagramFinding",
        site: { at: "overview" },
        line: 5,
        column: 1,
        language: "reladraw",
        finding: { kind: "color", line: 2, key: "fill", value: "#f0f" },
      },
    ]);
    expect(reviewWarnings(artifact)).toEqual([]);
    const [warning] = warnings;
    expect(warning === undefined ? "" : describeWarning(warning)).toContain(
      "overview body 5:1 reladraw diagram: fill: #f0f is a colour written by hand",
    );
  });

  it("says a layout finding with its check's name, and how to turn it off", () => {
    expect(
      describeWarning({
        kind: "diagramFinding",
        site: { at: "overview" },
        line: 4,
        column: 1,
        language: "reladraw",
        finding: { kind: "layout", line: 1, check: "edge-node-overlap", message: "line crosses b" },
      }),
    ).toBe(
      "overview body 4:1 reladraw diagram: line crosses b (edge-node-overlap) — it is drawn as written; fix the source, or turn the check off with `diagram checks: (edge-node-overlap: off)`",
    );
  });

  it("says a diagram's link goes nowhere in Reviewer, and where the link belongs", () => {
    expect(
      describeWarning({
        kind: "diagramFinding",
        site: { at: "overview" },
        line: 6,
        column: 1,
        language: "reladraw",
        finding: { kind: "link", line: 2 },
      }),
    ).toBe(
      "overview body 6:1 reladraw diagram: a url: is not followed in Reviewer, which draws a diagram as a picture — put the link in the prose around the diagram instead",
    );
  });
});

describe("code outside the diff, read at the head", () => {
  /** A head that holds the files named, and records every path it was asked about. */
  function headWith(files: Record<string, HeadFile>): { head: HeadLookup; asked: string[] } {
    const asked: string[] = [];
    return {
      asked,
      head: {
        rev: "0123456789abcdef0123456789abcdef01234567",
        read: (path) => {
          asked.push(path);
          return files[path] ?? { kind: "absent" };
        },
      },
    };
  }

  const HEAD_FILES: Record<string, HeadFile> = {
    "src/acks.ts": { kind: "text", lines: 40 },
    "fixtures/huge.json": { kind: "tooLarge", bytes: 40_000_000, limit: 33_554_432 },
    "docs/flow.png": { kind: "binary" },
    "src/flaky.ts": { kind: "unread" },
  };

  /** The problems an artifact raises with `body` as its overview and `postable` on its comment,
   * against a head that holds `HEAD_FILES` — or against no head at all. */
  function problemsOf(
    body: string,
    options: { postable?: string; head?: HeadLookup | null } = {},
  ): ValidationProblem[] {
    const parsed = parseReviewArtifact(
      JSON.stringify(
        validArtifact({
          overview: { title: "Tour", body },
          comments: [
            {
              file: "src/foo.ts",
              side: "additions",
              startLine: 11,
              endLine: 13,
              body: "note",
              ...(options.postable === undefined ? {} : { postable: options.postable }),
            },
          ],
        }),
      ),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    const head = options.head === undefined ? headWith(HEAD_FILES).head : options.head;
    const deps: ValidationDeps = head === null ? {} : { head };
    return validatePlacement(parsed.artifact, parsed.artifact.patch ?? "", deps);
  }

  it("passes a reference to an unchanged file whose lines are there, whole files included", () => {
    expect(
      problemsOf(
        "The [ack handler](src/acks.ts:20-34), [its end](src/acks.ts:40), [the file](src/acks.ts) and [the picture](docs/flow.png).",
      ),
    ).toEqual([]);
  });

  it("reads an outside file once per path, and never asks about a file in the diff", () => {
    const { head, asked } = headWith(HEAD_FILES);
    expect(
      problemsOf("[a](src/acks.ts:1) [b](src/acks.ts:2) [c](src/foo.ts:11) [d](src/bar.ts)", {
        head,
      }),
    ).toEqual([]);
    // The lookup is the shell's to remember (`cli/head-files.ts`); here every ask is recorded.
    expect(asked).toEqual(["src/acks.ts", "src/acks.ts"]);
  });

  it("still holds a file in the diff to its hunks, with a head to read", () => {
    expect(kinds(problemsOf("[drifted](src/foo.ts:30)"))).toEqual(["referenceOutdated"]);
  });

  it("refuses an outside reference whose file or lines are not at the head, with why", () => {
    expect(
      problemsOf(
        "[past](src/acks.ts:38-41) [gone](src/gone.ts:1) [picture lines](docs/flow.png:1-2) [escape](../etc/passwd)",
      ),
    ).toEqual([
      {
        kind: "referenceNotAtHead",
        site: { at: "overview" },
        label: "past",
        url: "src/acks.ts:38-41",
        path: "src/acks.ts",
        rev: "0123456789abcdef0123456789abcdef01234567",
        miss: { why: "beyond", lines: 40 },
      },
      expect.objectContaining({ label: "gone", miss: { why: "absent" } }),
      expect.objectContaining({ label: "picture lines", miss: { why: "binary" } }),
      expect.objectContaining({ label: "escape", miss: { why: "absent" } }),
    ]);
  });

  it("refuses @deletions on an outside reference, in prose and in a postable, without a read", () => {
    const { head, asked } = headWith(HEAD_FILES);
    const problems = problemsOf("[old](src/acks.ts:20-24@deletions)", {
      head,
      postable: "See [the handler](src/acks.ts:20-34@deletions).",
    });
    expect(problems).toEqual([
      expect.objectContaining({
        kind: "referenceNotAtHead",
        site: { at: "overview" },
        url: "src/acks.ts:20-24@deletions",
        miss: { why: "oldSide" },
      }),
      expect.objectContaining({
        kind: "referenceNotAtHead",
        site: { at: "comment", anchor: expect.objectContaining({ file: "src/foo.ts" }) as unknown },
        miss: { why: "oldSide" },
      }),
    ]);
    expect(asked).toEqual([]);
    const [problem] = problems;
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "overview body links [old](src/acks.ts:20-24@deletions) — src/acks.ts is not in the diff, so it is read at the head (0123456789ab): an unchanged file has one side — drop the @deletions suffix",
    );
  });

  it("refuses a file too large to read, whether or not it names lines", () => {
    const problems = problemsOf("[data](fixtures/huge.json) [rows](fixtures/huge.json:1-3)");
    expect(problems).toEqual([
      expect.objectContaining({
        kind: "referenceNotAtHead",
        label: "data",
        miss: { why: "tooLarge", bytes: 40_000_000, limit: 33_554_432 },
      }),
      expect.objectContaining({
        label: "rows",
        miss: expect.objectContaining({ why: "tooLarge" }),
      }),
    ]);
    const [problem] = problems;
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "overview body links [data](fixtures/huge.json) — fixtures/huge.json is not in the diff, so it is read at the head (0123456789ab): the file is 40000000 bytes, more than the 33554432 Reviewer reads — name it in backticks instead",
    );
  });

  it("never asks git about a path no repository could hold", () => {
    const { head, asked } = headWith(HEAD_FILES);
    problemsOf("[escape](../etc/passwd) [root](/etc/passwd)", { head });
    expect(asked).toEqual([]);
  });

  it("leaves a read the shell could not make to the shell", () => {
    expect(problemsOf("[flaky](src/flaky.ts:1-999)")).toEqual([]);
  });

  it("refuses an outside reference as before when there is no head to read", () => {
    expect(kinds(problemsOf("[ack](src/acks.ts:20)", { head: null }))).toEqual(["unresolvedLink"]);
  });

  it("holds a postable's references to the same rule", () => {
    expect(problemsOf("Fine.", { postable: "See [the handler](src/acks.ts:20-34)." })).toEqual([]);
    expect(problemsOf("Fine.", { postable: "See [the handler](src/acks.ts:50)." })).toEqual([
      expect.objectContaining({
        kind: "referenceNotAtHead",
        site: { at: "comment", anchor: expect.objectContaining({ file: "src/foo.ts" }) as unknown },
        miss: { why: "beyond", lines: 40 },
      }),
    ]);
  });

  it("says what is missing and where it looked, with the sha shortened", () => {
    const [problem] = problemsOf("[past](src/acks.ts:38-41)");
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "overview body links [past](src/acks.ts:38-41) — src/acks.ts is not in the diff, so it is read at the head (0123456789ab): the file has 40 lines — name lines inside it",
    );
  });

  it("passes a <Code> whose lines are at the head, in the diff or out of it", () => {
    const { head, asked } = headWith({ ...HEAD_FILES, "src/foo.ts": { kind: "text", lines: 14 } });
    expect(
      problemsOf(
        "<Code at='src/acks.ts:20-34' title='The handler' />\n\n<Code at='src/foo.ts:1-5' />",
        {
          head,
        },
      ),
    ).toEqual([]);
    // A `<Code>` of a changed file still reads the head: its rule is the head, not the hunk.
    expect(asked).toEqual(["src/acks.ts", "src/foo.ts"]);
  });

  it("refuses a <Code> whose lines are not at the head, located where it opens", () => {
    expect(problemsOf("Intro.\n\n<Code at='src/acks.ts:30-45' />")).toEqual([
      {
        kind: "tagLocationNotAtHead",
        site: { at: "overview" },
        line: 3,
        column: 1,
        tag: "Code",
        attribute: "at",
        anchor: { file: "src/acks.ts", side: "additions", startLine: 30, endLine: 45 },
        rev: "0123456789abcdef0123456789abcdef01234567",
        miss: { why: "beyond", lines: 40 },
      },
    ]);
    expect(problemsOf("<Code at='src/gone.ts:1-2' />")).toEqual([
      expect.objectContaining({ kind: "tagLocationNotAtHead", miss: { why: "absent" } }),
    ]);
  });

  it("refuses a <Code> it has no head to read, rather than pass what the app cannot draw", () => {
    const problems = problemsOf("<Code at='src/acks.ts:20-34' />", { head: null });
    expect(problems).toEqual([
      expect.objectContaining({
        kind: "tagLocationNotAtHead",
        rev: null,
        miss: { why: "noCheckout" },
      }),
    ]);
    const [problem] = problems;
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "overview body 1:1 <Code> at is read at the head: src/acks.ts additions 20-34 — there is no checkout to read it from — check the review where its repository is",
    );
  });

  it("refuses a <Code> at @deletions, which the head does not have, through the catalog", () => {
    expect(problemsOf("<Code at='src/acks.ts:20-34@deletions' />")).toEqual([
      expect.objectContaining({
        kind: "documentTag",
        tag: "Code",
        issue: {
          kind: "badAttributes",
          issues: [expect.stringContaining("no @deletions side") as unknown],
        },
      }),
    ]);
  });

  it("warns about a <Code> excerpt longer than a figure, like a <Diff>", () => {
    const parsed = parseReviewArtifact(
      JSON.stringify(
        validArtifact({
          overview: {
            title: "Tour",
            body: `<Code at='src/acks.ts:1-${DIFF_SLICE_LINE_BUDGET + 1}' />`,
          },
        }),
      ),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    const [warning] = reviewWarnings(parsed.artifact);
    expect(warning).toMatchObject({ kind: "sliceLong", tag: "Code" });
    expect(warning === undefined ? "" : describeWarning(warning)).toContain("<Code> shows");
  });
});

describe("<Compare>: two ranges, each in a hunk or at the head", () => {
  const head: HeadLookup = {
    rev: "0123456789abcdef0123456789abcdef01234567",
    read: (path) => (path === "src/acks.ts" ? { kind: "text", lines: 40 } : { kind: "absent" }),
  };

  function problemsOf(body: string, withHead = true): ValidationProblem[] {
    const parsed = parseReviewArtifact(
      JSON.stringify(validArtifact({ overview: { title: "Tour", body } })),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    return validatePlacement(
      parsed.artifact,
      parsed.artifact.patch ?? "",
      withHead ? { head } : {},
    );
  }

  it("passes a side in a hunk on either side, and an unchanged range at the head", () => {
    expect(
      problemsOf(
        [
          "<Compare left='src/foo.ts:10-11@deletions' right='src/foo.ts:10-13' />",
          "<Compare left='src/acks.ts:20-34' right='src/bar.ts:1-3' title='Modelled on the ack handler' />",
        ].join("\n\n"),
      ),
    ).toEqual([]);
  });

  it("reads a new-side range of a changed file outside its hunks at the head, as the file now is", () => {
    // src/foo.ts:1-3 is in the file but in no hunk: the head is where its lines are.
    const reads: string[] = [];
    const parsed = parseReviewArtifact(
      JSON.stringify(
        validArtifact({
          overview: {
            title: "Tour",
            body: "<Compare left='src/foo.ts:1-3' right='src/foo.ts:11-13' />",
          },
        }),
      ),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    expect(
      validatePlacement(parsed.artifact, parsed.artifact.patch ?? "", {
        head: {
          rev: "abc",
          read: (path) => {
            reads.push(path);
            return { kind: "text", lines: 20 };
          },
        },
      }),
    ).toEqual([]);
    expect(reads).toEqual(["src/foo.ts"]);
  });

  it("refuses an old-side range no hunk covers, with the hunks it could name", () => {
    const problems = problemsOf("<Compare left='src/foo.ts:1-3@deletions' right='src/bar.ts:2' />");
    expect(problems).toEqual([
      {
        kind: "tagLocationOutdated",
        site: { at: "overview" },
        line: 1,
        column: 1,
        tag: "Compare",
        attribute: "left",
        anchor: { file: "src/foo.ts", side: "deletions", startLine: 1, endLine: 3 },
        nearestHunks: [{ startLine: 10, endLine: 12 }],
      },
    ]);
    const [problem] = problems;
    expect(problem === undefined ? "" : describeProblem(problem)).toBe(
      "overview body 1:1 <Compare> left does not place in the diff: src/foo.ts deletions 1-3 — it must sit inside one hunk; nearest on that side: 10-12; did you mean `src/foo.ts:10-12@deletions` (hunk extent)",
    );
  });

  it("refuses an old side of a file not in the diff as not in the diff", () => {
    expect(problemsOf("<Compare left='src/acks.ts:1@deletions' right='src/bar.ts:2' />")).toEqual([
      expect.objectContaining({ kind: "tagLocationOutdated", nearestHunks: null }),
    ]);
  });

  it("refuses a new-side range outside the diff that is not at the head, or with no head", () => {
    expect(problemsOf("<Compare left='src/acks.ts:38-44' right='src/gone.ts:1' />")).toEqual([
      expect.objectContaining({
        kind: "tagLocationNotAtHead",
        attribute: "left",
        miss: { why: "beyond", lines: 40 },
      }),
      expect.objectContaining({
        kind: "tagLocationNotAtHead",
        attribute: "right",
        miss: { why: "absent" },
      }),
    ]);
    expect(problemsOf("<Compare left='src/acks.ts:1' right='src/bar.ts:2' />", false)).toEqual([
      expect.objectContaining({
        kind: "tagLocationNotAtHead",
        attribute: "left",
        rev: null,
        miss: { why: "noCheckout" },
      }),
    ]);
  });

  it("warns about a comparison whose longer side is past the figure budget", () => {
    const parsed = parseReviewArtifact(
      JSON.stringify(
        validArtifact({
          overview: {
            title: "Tour",
            body: `<Compare left='src/acks.ts:1-3' right='src/acks.ts:1-${DIFF_SLICE_LINE_BUDGET + 2}' />`,
          },
        }),
      ),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    expect(reviewWarnings(parsed.artifact)).toEqual([
      expect.objectContaining({
        kind: "sliceLong",
        tag: "Compare",
        lines: DIFF_SLICE_LINE_BUDGET + 2,
      }),
    ]);
  });
});

describe("<Finding>: a comment named by its place", () => {
  // TWO_FILE_PATCH places src/foo.ts additions 10-14 in one hunk.
  const comments = [
    { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13, body: "**Lost ack**" },
    { file: "src/foo.ts", side: "additions", startLine: 12, endLine: 12, body: "**Off by one**" },
    { file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2, body: "**Twin A**" },
    { file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2, body: "**Twin B**" },
  ] as const;

  function problemsOf(body: string): ValidationProblem[] {
    const parsed = parseReviewArtifact(
      JSON.stringify(validArtifact({ overview: { title: "Tour", body }, comments: [...comments] })),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    return validatePlacement(parsed.artifact, parsed.artifact.patch ?? "");
  }

  it("passes a place that is exactly one comment's anchor, though another overlaps it", () => {
    expect(problemsOf("<Finding at='src/foo.ts:12' />")).toEqual([]);
    expect(problemsOf("<Finding at='src/foo.ts:11-13' />")).toEqual([]);
  });

  it("refuses a place inside one comment's lines, handing over that comment's anchor to copy", () => {
    expect(problemsOf("<Finding at='src/foo.ts:13' />").map((p) => describeProblem(p))).toEqual([
      "overview body 1:1 <Finding> at='src/foo.ts additions 13-13' is no comment's anchor — it is inside the comment at 11-13; write at='src/foo.ts:11-13', the comment's own first and last line",
    ]);
  });

  it("says a place straddling one comment's edge overlaps it, not that it is inside", () => {
    const problems = problemsOf("<Finding at='src/foo.ts:13-14' />");
    expect(problems).toEqual([
      {
        kind: "findingUnresolved",
        site: { at: "overview" },
        line: 1,
        column: 1,
        tag: "Finding",
        attribute: "at",
        anchor: { file: "src/foo.ts", side: "additions", startLine: 13, endLine: 14 },
        matches: [],
        overlapping: [{ file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 }],
        onFile: [],
      },
    ]);
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 1:1 <Finding> at='src/foo.ts additions 13-14' is no comment's anchor — it overlaps the comment at 11-13; write at='src/foo.ts:11-13', the comment's own first and last line",
    ]);
  });

  it("refuses a place that overlaps two comments and is neither's anchor, naming both", () => {
    const problems = problemsOf("Why it matters:\n\n<Finding at='src/foo.ts:12-14' />");
    expect(problems).toEqual([
      {
        kind: "findingUnresolved",
        site: { at: "overview" },
        line: 3,
        column: 1,
        tag: "Finding",
        attribute: "at",
        anchor: { file: "src/foo.ts", side: "additions", startLine: 12, endLine: 14 },
        matches: [],
        overlapping: [
          { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 },
          { file: "src/foo.ts", side: "additions", startLine: 12, endLine: 12 },
        ],
        onFile: [],
      },
    ]);
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 3:1 <Finding> at='src/foo.ts additions 12-14' is no comment's anchor — it overlaps the comments at 11-13, 12-12; write the anchor of the one you mean exactly, its first and last line",
    ]);
  });

  it("refuses two comments on the very same anchor, which no place can tell apart", () => {
    const [problem] = problemsOf("<Finding at='src/bar.ts:2' />");
    expect(problem === undefined ? "" : describeProblem(problem)).toContain(
      "matches 2 comments on that very anchor — a <Finding> cannot tell them apart",
    );
  });

  it("refuses a place no comment overlaps, listing the comments on that file and side", () => {
    const problems = problemsOf(
      "<Finding at='src/foo.ts:20' />\n\n<Finding at='src/foo.ts:12@deletions' />",
    );
    expect(problems).toEqual([
      expect.objectContaining({
        kind: "findingUnresolved",
        matches: [],
        overlapping: [],
        onFile: [
          { file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 },
          { file: "src/foo.ts", side: "additions", startLine: 12, endLine: 12 },
        ],
      }),
      expect.objectContaining({
        kind: "findingUnresolved",
        matches: [],
        overlapping: [],
        onFile: [],
      }),
    ]);
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 1:1 <Finding> at='src/foo.ts additions 20-20' matches no comment — the comments on that file and side are at 11-13, 12-12; write one's anchor exactly, its first and last line",
      "overview body 3:1 <Finding> at='src/foo.ts deletions 12-12' matches no comment — no comment is anchored on that file and side; a <Finding> names one of this review's comments by its anchor (file, side, lines)",
    ]);
  });

  it("checks a <Finding> in a layer description and in a list item the same way", () => {
    const parsed = parseReviewArtifact(
      JSON.stringify(
        validArtifact({
          comments: [...comments],
          layers: [
            {
              label: "Leaf",
              description: "1. First step\n\n   <Finding at='src/foo.ts:99' />\n\n2. Next",
              ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
            },
          ],
        }),
      ),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    expect(validatePlacement(parsed.artifact, parsed.artifact.patch ?? "")).toEqual([
      expect.objectContaining({
        kind: "findingUnresolved",
        site: { at: "layer", layer: "1" },
        line: 3,
        column: 4,
      }),
    ]);
  });
});

describe("block tags inside list items", () => {
  function problemsOf(body: string): ValidationProblem[] {
    const parsed = parseReviewArtifact(
      JSON.stringify(validArtifact({ overview: { title: "Tour", body } })),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    return validatePlacement(parsed.artifact, parsed.artifact.patch ?? "");
  }

  it("passes a <Diff> indented under a numbered step, on the next line or after a blank one", () => {
    expect(
      problemsOf("1. Events carry a number\n   <Diff at='src/foo.ts:11-13' />\n2. Next"),
    ).toEqual([]);
    expect(
      problemsOf("1. Events carry a number\n\n   <Diff at='src/foo.ts:11-13' />\n\n2. Next"),
    ).toEqual([]);
    expect(problemsOf("- A step\n\n  <Diff at='src/foo.ts:11-13' focus='12' />")).toEqual([]);
  });

  it("places and locates a tag in a list item like any other, at its own column", () => {
    expect(problemsOf("1. A step\n\n   <Diff at='src/foo.ts:40-41' />")).toEqual([
      expect.objectContaining({ kind: "tagLocationOutdated", line: 3, column: 4 }),
    ]);
  });
});

describe("focus on a code figure", () => {
  it("refuses a focus outside at, as an attribute problem located at the tag", () => {
    const parsed = parseReviewArtifact(
      JSON.stringify(
        validArtifact({
          overview: { title: "Tour", body: "<Diff at='src/foo.ts:11-13' focus='13-14' />" },
        }),
      ),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    const problems = validatePlacement(parsed.artifact, parsed.artifact.patch ?? "");
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 1:1 <Diff> focus: lines 13-14 are not inside at (11-13) — focus names lines the figure shows",
    ]);
  });
});

describe("<Chapter>: a layer named by its label", () => {
  const layers: ReviewLayerDraft[] = [
    {
      label: "Subscription contract",
      ranges: [{ file: "src/foo.ts", side: "additions", startLine: 11, endLine: 13 }],
      children: [
        {
          label: "Wire",
          description: "Back to <Chapter label='Subscription contract'>the contract</Chapter>.",
          ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
        },
      ],
    },
    {
      label: "Wire",
      ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
    },
  ];

  function problemsOf(body: string): ValidationProblem[] {
    const parsed = parseReviewArtifact(
      JSON.stringify(validArtifact({ overview: { title: "Tour", body }, layers })),
    );
    if (!parsed.ok) {
      throw new Error("fixture must parse");
    }
    return validatePlacement(parsed.artifact, parsed.artifact.patch ?? "");
  }

  it("passes a label one layer carries, nested or not, from the overview and a description", () => {
    expect(problemsOf("Start with <Chapter label='Subscription contract' />.")).toEqual([]);
  });

  it("refuses a label no layer carries, naming the near miss when there is one", () => {
    const problems = problemsOf(
      "See <Chapter label='subscription  Contract' /> and <Chapter label='Nowhere' />.",
    );
    expect(problems).toEqual([
      {
        kind: "chapterUnresolved",
        site: { at: "overview" },
        line: 1,
        column: 5,
        tag: "Chapter",
        attribute: "label",
        label: "subscription  Contract",
        layers: [],
        nearest: "Subscription contract",
      },
      expect.objectContaining({ label: "Nowhere", layers: [], nearest: null }),
    ]);
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 1:5 <Chapter> label='subscription  Contract' names no layer — the label is 'Subscription contract', written exactly",
      "overview body 1:52 <Chapter> label='Nowhere' names no layer — write a layer's label exactly as it is in layers[].label",
    ]);
  });

  it("refuses a label two layers carry, naming both", () => {
    const [problem] = problemsOf("See <Chapter label='Wire' />.");
    expect(problem).toMatchObject({ kind: "chapterUnresolved", layers: ["1.1", "2"] });
    expect(problem === undefined ? "" : describeProblem(problem)).toContain(
      "names 2 layers (1.1, 2) — a chapter is linked by a label one layer carries; make the labels distinct",
    );
  });

  // A button inside a button: invalid DOM, and one click that runs two navigations — the inner
  // one closing the document, the outer arriving to find it closed and ending the trip.
  it("refuses a link inside a <Chapter>, a <Chapter> inside one, and one inside a [label](…)", () => {
    const at = "<Chapter label='Subscription contract'>";
    const problems = problemsOf(
      [
        `${at}see [the wire](src/foo.ts:11)</Chapter>.`,
        `${at}and <Chapter label='Subscription contract' /></Chapter>.`,
        "[via <Chapter label='Subscription contract' />](src/foo.ts:11).",
      ].join("\n\n"),
    );
    expect(problems).toEqual([
      {
        kind: "linkInLink",
        site: { at: "overview" },
        line: 1,
        column: 44,
        inner: "link",
        outer: "Chapter",
      },
      {
        kind: "linkInLink",
        site: { at: "overview" },
        line: 3,
        column: 44,
        inner: "Chapter",
        outer: "Chapter",
      },
      {
        kind: "linkInLink",
        site: { at: "overview" },
        line: 5,
        column: 6,
        inner: "Chapter",
        outer: "link",
      },
    ]);
    expect(problems.map((problem) => describeProblem(problem))).toEqual([
      "overview body 1:44 a [label](…) link sits inside a <Chapter> — one click goes one place: a link's words are plain text, so move it out beside the other",
      "overview body 3:44 a <Chapter> sits inside a <Chapter> — one click goes one place: a link's words are plain text, so move it out beside the other",
      "overview body 5:6 a <Chapter> sits inside a [label](…) link — one click goes one place: a link's words are plain text, so move it out beside the other",
    ]);
  });

  // `[words][ref]` resolves through its definition to the same anchor as `[words](…)`.
  it("refuses a reference-style link inside a <Chapter>, and a <Chapter> inside one", () => {
    const definition = "\n\n[docs]: https://example.com";
    const problems = problemsOf(
      [
        `[via <Chapter label='Subscription contract' />][docs].${definition}`,
        `<Chapter label='Subscription contract'>see [the docs][docs]</Chapter>.${definition}`,
      ].join("\n\n"),
    );
    expect(problems).toEqual([
      {
        kind: "linkInLink",
        site: { at: "overview" },
        line: 1,
        column: 6,
        inner: "Chapter",
        outer: "link",
      },
      {
        kind: "linkInLink",
        site: { at: "overview" },
        line: 5,
        column: 44,
        inner: "link",
        outer: "Chapter",
      },
    ]);
  });

  it("passes a <Chapter> beside a link, and inline markup in its words", () => {
    expect(
      problemsOf(
        "<Chapter label='Subscription contract'>the **contract**</Chapter>, as [the wire](src/foo.ts:11) shows.",
      ),
    ).toEqual([]);
  });
});
