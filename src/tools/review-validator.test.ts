import { describe, expect, it } from "vitest";
import { type ReviewLayerDraft, parseJsonDocument, type ReviewArtifact } from "../shared/review";
import {
  MULTI_STATUS_PATCH,
  RENAMES_PATCH,
  TWO_HUNKS_PATCH,
  buildManyHunksPatch,
} from "../shared/diff/fixtures";
import { kinds, validArtifact, validate } from "./fixtures";
import { parseReviewArtifact } from "./review-validator";
import { describeProblem } from "./review-problem-text";
import type { ValidationProblem } from "./review-problems";

describe("parseReviewArtifact, on a key the review has no place for", () => {
  it("refuses a layer's unknown keys", () => {
    const guidedLayer = {
      label: "Leaf",
      ranges: [{ file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 }],
      focus: { file: "src/bar.ts", side: "additions", startLine: 2, endLine: 2 },
      visual: { kind: "flow" },
    };
    const artifact = { ...validArtifact(), layers: [guidedLayer] };

    expect(parseReviewArtifact(artifact)).toEqual({
      ok: false,
      problems: [
        { kind: "schema", path: "layers[0]", message: 'Unrecognized keys: "focus", "visual"' },
      ],
    });
  });
});

describe("parseJsonDocument, on a file nested deeper than any review", () => {
  it("reports the depth as an issue instead of throwing", () => {
    const levels = 10_000;
    const outline = `${'{"label":"Group","children":['.repeat(levels)}{"label":"Leaf"}${"]}".repeat(levels)}`;
    const bytes = JSON.stringify({ ...validArtifact(), layers: "OUTLINE" }).replace(
      '"OUTLINE"',
      `[${outline}]`,
    );

    expect(parseJsonDocument(bytes)).toEqual({
      ok: false,
      issues: [
        {
          code: "custom",
          path: [],
          message: "The file nests more than 100 levels deep, and no review does.",
        },
      ],
    });
  });
});

describe("parseReviewArtifact + validatePlacement", () => {
  it("returns ok for an artifact whose every anchor places and every link resolves", () => {
    expect(validate(validArtifact())).toEqual({ ok: true });
  });

  it("flags a comment range outside any hunk and a comment on an absent file with exact locators", () => {
    const artifact = validArtifact({
      comments: [
        { file: "src/foo.ts", side: "additions", startLine: 50, endLine: 50, body: "drifted" },
        { file: "src/gone.ts", side: "additions", startLine: 1, endLine: 1, body: "absent" },
      ],
    });

    const report = validate(artifact);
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

    const report = validate(artifact);
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems).toEqual([
      {
        kind: "commentAnchorOutdated",
        anchor: { file: "src/two-hunks.txt", side: "additions", startLine: 5, endLine: 28 },
        nearestHunks: [
          { startLine: 1, endLine: 6 },
          { startLine: 27, endLine: 33 },
        ],
      },
    ]);
  });

  it("places a comment authored before a rename, and still fails a layer range on the old path", () => {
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

    const report = validate(artifact);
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

    const report = validate(artifact);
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
    const report = validate(artifact);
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

    const report = validate(artifact);
    expect(report.ok).toBe(false);
    if (report.ok) return;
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

    expect(validate(artifact).ok).toBe(true);
  });

  it("passes a line reference that places, on either side", () => {
    const artifact = validArtifact({
      overview: {
        title: "Tour",
        body: "Produced in [one](src/foo.ts:11-13), was [there](src/foo.ts:11@deletions).",
      },
    });

    expect(validate(artifact).ok).toBe(true);
  });

  it("flags a line reference whose range no hunk covers, with a comment's own locator", () => {
    const artifact = validArtifact({
      overview: { title: "Tour", body: "The caller in [foo](src/foo.ts:50-51) never awaits it." },
    });

    const report = validate(artifact);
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

    const report = validate(artifact);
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

    const report = validate(artifact);
    expect(report.ok).toBe(false);
    if (report.ok) return;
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

    const report = validate(artifact);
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

    expect(validate(artifact).ok).toBe(true);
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

    const report = validate(artifact);
    expect(report.ok).toBe(false);
    if (report.ok) return;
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

    const report = validate(artifact);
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

  it("says where a misplaced anchor would place, so the fix needs no second look at the diff", () => {
    const artifact = validArtifact({
      patch: TWO_HUNKS_PATCH,
      comments: [
        { file: "src/two-hunks.txt", side: "additions", startLine: 5, endLine: 28, body: "note" },
      ],
      layers: [],
    });
    const report = validate(artifact);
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
    const report = validate(artifact);
    expect(report.ok).toBe(false);
    if (report.ok) return;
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
    const report = validate(artifact);
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems.map(describeProblem)).toEqual([
      "layer 1, range 1 does not place in the diff: doomed.txt additions 1-1 — that file has no hunk on that side",
      "layer 1, range 2 does not place in the diff: never.txt additions 1-1 — that file is not in the diff",
    ]);
  });

  it("reports a bad side enum as a schema problem on the offending path without throwing", () => {
    const artifact = {
      ...validArtifact(),
      comments: [{ file: "src/foo.ts", side: "old", startLine: 11, endLine: 13, body: "bad" }],
    };
    const report = validate(artifact);
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems).toContainEqual(
      expect.objectContaining({ kind: "schema", path: "comments[0].side" }),
    );
  });

  it("reports a descending range as a schema problem, at the endLine that has to change", () => {
    const artifact = {
      ...validArtifact(),
      comments: [
        { file: "src/foo.ts", side: "additions", startLine: 13, endLine: 11, body: "bad" },
      ],
    };
    const report = validate(artifact);
    expect(report.ok).toBe(false);
    if (report.ok) return;
    expect(report.problems).toContainEqual(
      expect.objectContaining({ kind: "schema", path: "comments[0].endLine" }),
    );
  });

  it("reports a diff with no changes as the missing-patch problem", () => {
    expect(validate({ ...validArtifact(), patch: undefined })).toEqual({
      ok: false,
      problems: [{ kind: "missingPatch" }],
    });
  });
});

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
    const report = validate(validArtifact({ layers }));
    return report.ok ? [] : report.problems;
  };

  it("accepts a nested tree", () => {
    expect(problemsFor([group("Group", [group("Inner", [stop()])]), stop("After")])).toEqual([]);
  });

  it("accepts a parent that carries ranges of its own — extent is own plus descendants'", () => {
    expect(problemsFor([stop("Parent", [stop()])])).toEqual([]);
  });

  it("refuses nesting past the depth cap, naming the shallowest offender once per chain", () => {
    const chain = group("l1", [
      group("l2", [
        group("l3", [group("l4", [group("l5", [group("l6", [group("l7", [stop("l8")])])])])]),
      ]),
    ]);
    expect(problemsFor([chain])).toEqual([
      { kind: "nestingTooDeep", layer: "1.1.1.1.1.1", depth: 6 },
    ]);

    const branching = group("l1", [
      group("l2", [group("l3", [group("l4", [group("l5", [stop("l6a"), stop("l6b")])])])]),
    ]);
    expect(problemsFor([branching])).toEqual([
      { kind: "nestingTooDeep", layer: "1.1.1.1.1.1", depth: 6 },
      { kind: "nestingTooDeep", layer: "1.1.1.1.1.2", depth: 6 },
    ]);
  });

  it("refuses a layer that reaches no code at all, at any depth", () => {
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
    const report = validate(validArtifact({ overview }));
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
      validArtifact({
        overview: { title: "T", body: "Body.", verdict: "ready", about: "a\nb" },
      }),
    );
    expect(report.ok ? [] : report.problems).toEqual([
      { kind: "schema", path: "overview.about", message: "one line: it holds a line break" },
    ]);
  });
});
