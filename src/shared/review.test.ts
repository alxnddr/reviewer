import { describe, expect, it } from "vitest";
import * as z from "zod";
import {
  ARTIFACT_JSON_FORMAT,
  Comment,
  importReview,
  parseArtifactBytes,
  pinReview,
  repoDisplayName,
  reservedTag,
  ReviewAnchor,
  ReviewArtifact,
  ReviewComment,
  ReviewLayerRange,
  ReviewOrigin,
  ReviewOverview,
  reviewOriginFor,
  type ReviewStamp,
} from "./review";

const SHA_40 = "a".repeat(40);

function validArtifact(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    repo: "/repos/app",
    base: "main",
    head: SHA_40,
    comments: [
      { file: "src/a.ts", side: "additions", startLine: 10, endLine: 12, body: "look here" },
    ],
    layers: [
      {
        label: "Wire the library",
        summary: "Bring the diff lib into main",
        ranges: [{ file: "src/a.ts", side: "additions", startLine: 10, endLine: 20 }],
      },
    ],
    ...overrides,
  };
}

/** Deterministic identity so a stamped import is exactly assertable. */
function fixedStamp(): ReviewStamp {
  let next = 0;
  return {
    newId: () => `id-${(next += 1)}`,
  };
}

describe("the anchor extend chain", () => {
  // `Comment` inherits the ascending refine through two `.extend()` hops and is the schema
  // persisted session state is re-parsed with (`session.ts`), where nothing else would
  // notice it going missing. `.extend()` preserving a refinement is a zod behavior, not a
  // language one, so it is pinned here: a release that stopped preserving it would
  // otherwise silently reopen "descending range accepted" on the app side alone.
  const descending = { file: "src/a.ts", side: "additions", startLine: 12, endLine: 10 };

  it("rejects a descending range at every hop, at the endLine that has to change", () => {
    for (const parsed of [
      ReviewAnchor.safeParse(descending),
      Comment.safeParse({
        ...descending,
        body: "why",
        id: "11111111-1111-4111-8111-111111111111",
      }),
    ]) {
      expect(parsed.success).toBe(false);
      expect(parsed.success ? [] : parsed.error.issues.map((issue) => issue.path)).toEqual([
        ["endLine"],
      ]);
    }
  });
});

describe("ReviewArtifact", () => {
  it("parses a valid artifact", () => {
    expect(ReviewArtifact.safeParse(validArtifact()).success).toBe(true);
  });

  it("rejects a malformed artifact", () => {
    expect(ReviewArtifact.safeParse(validArtifact({ comments: "nope" })).success).toBe(false);
  });

  it("refuses an unknown key rather than silently dropping it", () => {
    // The artifact is throwaway and unversioned, so a leftover or mistyped key is a typo to
    // surface, never a field to swallow.
    expect(ReviewArtifact.safeParse(validArtifact({ version: 1 })).success).toBe(false);
  });

  it("accepts a comments-only artifact — no `layers` key at all", () => {
    const parsed = ReviewArtifact.safeParse({
      repo: "/repos/app",
      base: "main",
      head: SHA_40,
      comments: [{ file: "src/a.ts", side: "additions", startLine: 1, endLine: 1, body: "why" }],
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.layers).toEqual([]);
  });

  it("accepts a layers-only artifact — no `comments` key at all", () => {
    const parsed = ReviewArtifact.safeParse({
      repo: "/repos/app",
      base: "main",
      head: SHA_40,
      layers: [
        {
          label: "The change",
          ranges: [{ file: "src/a.ts", side: "additions", startLine: 1, endLine: 1 }],
        },
      ],
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.comments).toEqual([]);
  });

  it("accepts a layer that carries only a label and its ranges", () => {
    const parsed = ReviewArtifact.safeParse(
      validArtifact({
        layers: [
          {
            label: "The change",
            ranges: [{ file: "src/a.ts", side: "additions", startLine: 1, endLine: 1 }],
          },
        ],
      }),
    );
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.layers[0]).toEqual({
      label: "The change",
      ranges: [{ file: "src/a.ts", side: "additions", startLine: 1, endLine: 1 }],
      children: [],
    });
  });

  it("accepts a layer with or without the optional long-form description", () => {
    const withDescription = validArtifact({
      layers: [
        {
          label: "Wire the library",
          summary: "Bring the diff lib into main",
          description: "The chapter prose. See `src/a.ts` for the seam.",
          ranges: [{ file: "src/a.ts", side: "additions", startLine: 10, endLine: 20 }],
        },
      ],
    });
    expect(ReviewArtifact.safeParse(withDescription).success).toBe(true);
    expect(ReviewArtifact.safeParse(validArtifact()).success).toBe(true);
  });
});

describe("importReview", () => {
  it("stamps a uuid id on each imported comment", () => {
    const twoComments = validArtifact({
      layers: [],
      comments: [
        { file: "src/a.ts", side: "additions", startLine: 1, endLine: 1, body: "one" },
        { file: "src/b.ts", side: "deletions", startLine: 4, endLine: 5, body: "two" },
      ],
    });
    const result = importReview(JSON.stringify(twoComments), fixedStamp());

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.review.comments).toEqual([
      {
        file: "src/a.ts",
        side: "additions",
        startLine: 1,
        endLine: 1,
        body: "one",
        id: "id-1",
      },
      {
        file: "src/b.ts",
        side: "deletions",
        startLine: 4,
        endLine: 5,
        body: "two",
        id: "id-2",
      },
    ]);
  });

  it("derives the repo's display name from its path — the artifact never carries one", () => {
    const result = importReview(JSON.stringify(validArtifact()), fixedStamp());

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.review.repo).toEqual({ path: "/repos/app", name: "app" });
    expect(result.review.base).toBe("main");
    expect(result.review.head).toBe(SHA_40);
  });

  it("flattens the authored tree depth-first, stamping id and parent", () => {
    const artifact = validArtifact({
      comments: [],
      layers: [
        {
          label: "Group",
          children: [
            {
              label: "First child",
              ranges: [{ file: "a.ts", side: "additions", startLine: 1, endLine: 1 }],
              children: [
                {
                  label: "Grandchild",
                  ranges: [{ file: "a.ts", side: "additions", startLine: 2, endLine: 2 }],
                },
              ],
            },
            {
              label: "Second child",
              ranges: [{ file: "b.ts", side: "additions", startLine: 1, endLine: 1 }],
            },
          ],
        },
        { label: "Tail", ranges: [{ file: "c.ts", side: "additions", startLine: 1, endLine: 1 }] },
      ],
    });
    const result = importReview(JSON.stringify(artifact), fixedStamp());

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    // Document order is the walk: a subtree is contiguous and follows its parent, and the
    // ids are the app's, in the order they were handed out.
    expect(result.review.layers.map((layer) => [layer.label, layer.id, layer.parent])).toEqual([
      ["Group", "id-1", undefined],
      ["First child", "id-2", "id-1"],
      ["Grandchild", "id-3", "id-2"],
      ["Second child", "id-4", "id-1"],
      ["Tail", "id-5", undefined],
    ]);
  });

  it("keeps a bare layer bare: no summary, no description, no parent", () => {
    const artifact = validArtifact({
      comments: [],
      layers: [
        {
          label: "Only a label",
          ranges: [{ file: "a.ts", side: "additions", startLine: 1, endLine: 3 }],
        },
      ],
    });
    const result = importReview(JSON.stringify(artifact), fixedStamp());

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.review.layers).toEqual([
      {
        id: "id-1",
        label: "Only a label",
        ranges: [{ file: "a.ts", side: "additions", startLine: 1, endLine: 3 }],
      },
    ]);
  });

  it("carries an embedded patch through as a real value and layers in authored order", () => {
    const artifact = validArtifact({
      patch: "diff --git a/x b/x",
      layers: [
        { label: "B", summary: "second" },
        { label: "A", summary: "first" },
      ],
    });
    const result = importReview(JSON.stringify(artifact), fixedStamp());

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.review.patch).toBe("diff --git a/x b/x");
    expect(result.review.layers.map((layer) => layer.label)).toEqual(["B", "A"]);
  });

  it("models a missing embedded patch as null, never undefined", () => {
    const result = importReview(JSON.stringify(validArtifact()), fixedStamp());

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.review.patch).toBeNull();
  });

  it("rejects a base ref that smuggles a flag before it can reach a spawn", () => {
    const tampered = validArtifact({ base: "--upload-pack=/tmp/evil" });
    const result = importReview(JSON.stringify(tampered), fixedStamp());

    expect(result).toEqual({
      ok: false,
      error: "invalidContent",
      reason: expect.stringContaining("base"),
    });
  });

  it("rejects a flag smuggled through the head ref too, not only base", () => {
    const tampered = validArtifact({ head: "--upload-pack=/tmp/evil" });
    const result = importReview(JSON.stringify(tampered), fixedStamp());

    expect(result).toEqual({
      ok: false,
      error: "invalidContent",
      reason: expect.stringContaining("head"),
    });
  });

  it("rejects a relative repo path — the artifact records the work-tree toplevel", () => {
    const result = importReview(JSON.stringify(validArtifact({ repo: "repos/app" })), fixedStamp());

    expect(result).toEqual({
      ok: false,
      error: "invalidContent",
      reason: expect.stringContaining("Repo path must be absolute"),
    });
  });

  it("returns a typed failure for corrupt bytes instead of throwing", () => {
    expect(importReview("{ not json", fixedStamp())).toEqual({
      ok: false,
      error: "invalidContent",
      reason: expect.stringContaining("JSON"),
    });
  });

  it("names the offending field in its reason, so a hand-edited artifact says where", () => {
    const broken = validArtifact({
      comments: [
        { file: "src/a.ts", side: "sideways", startLine: 10, endLine: 12, body: "look here" },
      ],
    });
    const result = importReview(JSON.stringify(broken), fixedStamp());

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    // The locator is the dot path zod itself would print — array indices bracketed — so the
    // reader can find the one place in the file that has to change.
    expect(result.reason).toContain("comments[0].side");
  });

  it("bounds the name of a key it left out — the name is the untrusted file's own text", () => {
    // An artifact is up to 32 MiB of JSON somebody else may have written: the line on the
    // overview must not become a 5 KB text node.
    const bloated = validArtifact({ ["k".repeat(5_000)]: 1 });
    const result = importReview(JSON.stringify(bloated), fixedStamp());

    expect(result.ok && result.review.leftOut).toEqual({
      fields: [`${"k".repeat(40)}…`],
      moreFields: 0,
      wholeFileRanges: 0,
    });
  });
});

describe("importReview of a file another build of rvw wrote", () => {
  // The guided build's layer: everything this build knows, plus the two keys it does not. The
  // same artifact is refused by the gate `rvw emit` runs (`tools/review-validator.test.ts`).
  const GUIDED_LAYER = {
    label: "Number events per stream",
    ranges: [{ file: "src/a.ts", side: "additions", startLine: 10, endLine: 20 }],
    focus: { file: "src/a.ts", side: "additions", startLine: 12, endLine: 14 },
    visual: {
      kind: "skeleton",
      caption: "What publish() now does",
      lines: [{ depth: 0, code: "publish(stream)", status: "same" }],
    },
  };

  it("opens it without the keys this build does not know, and names them", () => {
    const result = importReview(
      JSON.stringify(validArtifact({ comments: [], layers: [GUIDED_LAYER] })),
      fixedStamp(),
    );

    expect(result).toEqual({
      ok: true,
      review: expect.objectContaining({
        layers: [
          {
            id: "id-1",
            label: "Number events per stream",
            ranges: [{ file: "src/a.ts", side: "additions", startLine: 10, endLine: 20 }],
          },
        ],
        leftOut: { fields: ["focus", "visual"], moreFields: 0, wholeFileRanges: 0 },
      }),
    });
  });

  it("reports nothing left out of a file this build wrote", () => {
    const result = importReview(JSON.stringify(validArtifact()), fixedStamp());

    expect(result.ok && result.review.leftOut).toBeUndefined();
  });

  it("drops unknown keys at every depth of the outline in one more pass", () => {
    // A parent and its child both carry unknown keys: zod reports both in the first pass, so
    // one removal and one more parse are enough.
    const artifact = validArtifact({
      comments: [],
      layers: [{ ...GUIDED_LAYER, children: [{ ...GUIDED_LAYER, label: "Child", hue: 3 }] }],
    });
    const result = importReview(JSON.stringify(artifact), fixedStamp());

    expect(result.ok && result.review.layers.map((layer) => layer.label)).toEqual([
      "Number events per stream",
      "Child",
    ]);
    expect(result.ok && result.review.leftOut).toEqual({
      fields: ["focus", "visual", "hue"],
      moreFields: 0,
      wholeFileRanges: 0,
    });
  });

  it("names a key once, never the keys inside it", () => {
    // `visual` holds `kind`, `caption` and `lines`; only `visual` was left out.
    const result = importReview(
      JSON.stringify(validArtifact({ layers: [GUIDED_LAYER, GUIDED_LAYER] })),
      fixedStamp(),
    );

    expect(result.ok && result.review.leftOut?.fields).toEqual(["focus", "visual"]);
  });

  it("names a key a plain object drops without a word: on the overview, a comment, the pull request", () => {
    const artifact = validArtifact({
      overview: { title: "T", body: "B", visual: { kind: "flow" } },
      comments: [
        { file: "src/a.ts", side: "additions", startLine: 1, endLine: 1, body: "b", mood: "x" },
      ],
      // `pr` is a discriminated union, whose one arm is a plain object: the unknown key inside
      // the arm is dropped by the arm, not reported as an `invalid_union`.
      pr: { host: "github.com", owner: "acme", repo: "app", number: 4, draft: true },
    });
    const result = importReview(JSON.stringify(artifact), fixedStamp());

    // In the order the file has them: `comments` comes before `overview` in `validArtifact`.
    expect(result.ok && result.review.leftOut?.fields).toEqual(["mood", "visual", "draft"]);
    expect(result.ok && result.review.pr).toEqual({
      host: "github.com",
      owner: "acme",
      repo: "app",
      number: 4,
    });
  });

  it("drops an own __proto__ key as a key, and leaves the prototype alone", () => {
    const bytes = JSON.stringify(validArtifact({ comments: [] })).replace(
      '"layers":[{',
      '"layers":[{"__proto__":{"polluted":true},',
    );
    const result = importReview(bytes, fixedStamp());

    expect(result.ok && result.review.leftOut?.fields).toEqual(["__proto__"]);
    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
  });

  it("still refuses a file with a real problem, and names the problem rather than a key", () => {
    const artifact = validArtifact({ comments: [], layers: [GUIDED_LAYER], repo: "repos/app" });

    expect(importReview(JSON.stringify(artifact), fixedStamp())).toEqual({
      ok: false,
      error: "invalidContent",
      reason: "repo — Repo path must be absolute",
    });
  });

  it("still refuses a file that names no repository", () => {
    const { repo: _repo, ...artifact } = validArtifact();

    expect(importReview(JSON.stringify(artifact), fixedStamp())).toEqual({
      ok: false,
      error: "invalidContent",
      reason: "repo — Invalid input: expected string, received undefined",
    });
  });

  it("leaves out and counts a range that names a whole file, at any depth", () => {
    const line = { file: "src/a.ts", side: "additions", startLine: 1, endLine: 2 };
    const artifact = validArtifact({
      comments: [],
      layers: [
        {
          label: "Parent",
          ranges: [{ file: "src/b.ts" }, line],
          children: [{ label: "Child", ranges: [{ file: "src/c.ts", note: "all of it" }] }],
        },
      ],
    });
    const result = importReview(JSON.stringify(artifact), fixedStamp());

    expect(result.ok && result.review.layers.map((layer) => layer.ranges)).toEqual([[line], []]);
    expect(result.ok && result.review.leftOut).toEqual({
      fields: [],
      moreFields: 0,
      wholeFileRanges: 2,
    });
  });

  it("reads the overview's lede and steps into its body, ahead of the notes", () => {
    const artifact = validArtifact({
      overview: {
        title: "Hold one socket",
        lede: "Clients polled; now they subscribe.",
        steps: ["Number the events", "Subscribe once"],
        body: "Checked: the counter.",
        verdict: "caution",
      },
    });
    const result = importReview(JSON.stringify(artifact), fixedStamp());

    expect(result.ok && result.review.overview).toEqual({
      title: "Hold one socket",
      body: "Clients polled; now they subscribe.\n\n1. Number the events\n2. Subscribe once\n\nChecked: the counter.",
      verdict: "caution",
    });
    expect(result.ok && result.review.leftOut).toBeUndefined();
  });

  it("reads a lede alone as the whole body", () => {
    const artifact = validArtifact({ overview: { title: "T", lede: "What and why." } });
    const result = importReview(JSON.stringify(artifact), fixedStamp());

    expect(result.ok && result.review.overview).toEqual({ title: "T", body: "What and why." });
  });

  it("leaves out an overview with no text under its title, and names it", () => {
    const result = importReview(
      JSON.stringify(validArtifact({ overview: { title: "Hold one socket" } })),
      fixedStamp(),
    );

    expect(result.ok && result.review.overview).toBeNull();
    expect(result.ok && result.review.leftOut?.fields).toEqual(["overview"]);
  });

  it("reads a good lede beside a steps it cannot read, and names the steps", () => {
    const artifact = validArtifact({
      overview: { title: "T", lede: "What and why.", steps: { not: "a list" }, body: "Notes." },
    });
    const result = importReview(JSON.stringify(artifact), fixedStamp());

    expect(result.ok && result.review.overview).toEqual({
      title: "T",
      body: "What and why.\n\nNotes.",
    });
    expect(result.ok && result.review.leftOut?.fields).toEqual(["steps"]);
  });

  it("reads good steps beside a lede it cannot read, and names the lede", () => {
    const artifact = validArtifact({ overview: { title: "T", lede: 7, steps: ["One", "Two"] } });
    const result = importReview(JSON.stringify(artifact), fixedStamp());

    expect(result.ok && result.review.overview).toEqual({ title: "T", body: "1. One\n2. Two" });
    expect(result.ok && result.review.leftOut?.fields).toEqual(["lede"]);
  });

  it("refuses a body that is not text rather than writing the lede over it", () => {
    const artifact = validArtifact({ overview: { title: "T", lede: "What and why.", body: 7 } });

    expect(importReview(JSON.stringify(artifact), fixedStamp())).toEqual({
      ok: false,
      error: "invalidContent",
      reason: "overview.body — Invalid input: expected string, received number",
    });
  });

  it("drops an unknown key only where it was found, never a known key of the same name elsewhere", () => {
    // A top-level `summary` is unknown; a layer's `summary` is the layer's own. The layer's
    // `focus` is unknown too, so the removal passes through the layer on its way to `focus`.
    const artifact = validArtifact({
      summary: "not a top-level key",
      layers: [{ label: "L", summary: "The layer's own", ranges: [], focus: 1 }],
    });
    const result = importReview(JSON.stringify(artifact), fixedStamp());

    expect(result.ok && result.review.layers[0]?.summary).toBe("The layer's own");
    // In the file's order: `validArtifact` has `layers` before the added `summary`.
    expect(result.ok && result.review.leftOut?.fields).toEqual(["focus", "summary"]);
  });
});

describe("importReview of a file nested deeper than any review", () => {
  /** `count` arrays, each inside the last, as JSON text. */
  const nestedArrays = (count: number): string => `${"[".repeat(count)}${"]".repeat(count)}`;
  /** A valid artifact's text with `marker`'s JSON string replaced by `json`. */
  const withJsonAt = (artifact: Record<string, unknown>, marker: string, json: string): string =>
    JSON.stringify(artifact).replace(JSON.stringify(marker), json);
  const TOO_DEEP = {
    ok: false,
    error: "invalidContent",
    reason: "The file nests more than 100 levels deep, and no review does.",
  };

  it("refuses 100000 levels under an unknown key beside a key the strict schema reports, quickly and without throwing", () => {
    const artifact = validArtifact({
      comments: [
        {
          file: "src/a.ts",
          side: "additions",
          startLine: 1,
          endLine: 1,
          body: "b",
          deep: "DEEP",
        },
      ],
      layers: [{ label: "L", ranges: [], focus: 1 }],
    });
    const bytes = withJsonAt(artifact, "DEEP", nestedArrays(100_000));
    const started = performance.now();

    expect(importReview(bytes, fixedStamp())).toEqual(TOO_DEEP);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("refuses an outline nested deeper than the bound, which zod's own parse cannot follow", () => {
    // Written as text: `JSON.stringify` recurses too, and cannot write it.
    const levels = 10_000;
    const outline = `${'{"label":"Group","children":['.repeat(levels)}{"label":"Leaf"}${"]}".repeat(levels)}`;

    expect(
      importReview(
        withJsonAt(validArtifact({ layers: "OUTLINE" }), "OUTLINE", `[${outline}]`),
        fixedStamp(),
      ),
    ).toEqual(TOO_DEEP);
  });

  it("opens a file just inside the bound, deep under an unknown key, and names the key", () => {
    // The document is 1 + comments 2 + comment 3; 97 arrays more makes 100 levels.
    const artifact = validArtifact({
      comments: [
        {
          file: "src/a.ts",
          side: "additions",
          startLine: 1,
          endLine: 1,
          body: "b",
          deep: "DEEP",
        },
      ],
      layers: [{ label: "L", ranges: [], focus: 1 }],
    });
    const at = (count: number): string => withJsonAt(artifact, "DEEP", nestedArrays(count));

    expect(importReview(at(97), fixedStamp())).toEqual({
      ok: true,
      review: expect.objectContaining({
        leftOut: { fields: ["deep", "focus"], moreFields: 0, wholeFileRanges: 0 },
      }),
    });
    expect(importReview(at(98), fixedStamp())).toEqual(TOO_DEEP);
  });
});

describe("the unions in ReviewArtifact", () => {
  // `parseArtifactTolerantly` removes the unknown keys zod reports as `unrecognized_keys`. Inside
  // a union arm they would come back folded into an `invalid_union`, never removed, and the file
  // would be refused for a key this build is meant to drop. So no union may have a strict arm.
  // Walked over the schema rather than listed, so a union added anywhere is checked.
  /** One union the walk found: how many arms it has, and how many of them are strict. */
  type UnionArms = { arms: number; strictArms: number };

  /** Every union reachable from `schema`. */
  function unionsIn(schema: z.core.$ZodType): UnionArms[] {
    const seen = new Set<z.core.$ZodType>();
    const unions: UnionArms[] = [];
    const visit = (node: z.core.$ZodType): void => {
      if (seen.has(node)) {
        return;
      }
      seen.add(node);
      if (node instanceof z.ZodObject) {
        for (const field of Object.values<z.core.$ZodType>(node.shape)) {
          visit(field);
        }
      } else if (node instanceof z.ZodUnion) {
        const arms: readonly z.core.$ZodType[] = node.options;
        unions.push({
          arms: arms.length,
          strictArms: arms.filter(
            (arm) => arm instanceof z.ZodObject && arm.def.catchall instanceof z.ZodNever,
          ).length,
        });
        for (const arm of arms) {
          visit(arm);
        }
      } else if (node instanceof z.ZodOptional || node instanceof z.ZodDefault) {
        visit(node.unwrap());
      } else if (node instanceof z.ZodArray) {
        visit(node.element);
      }
    };
    visit(schema);
    return unions;
  }

  it("have no strictObject arm, so an unknown key in one is dropped like any other", () => {
    const unions = unionsIn(ReviewArtifact);

    // `ReviewRef` (a branch or a sha; `base` and `head` are the one schema) and `pr`: the walk
    // reached them.
    expect(unions.length).toBeGreaterThanOrEqual(2);
    expect(unions.filter((union) => union.strictArms > 0)).toEqual([]);
  });

  it("would find a strict arm if one were added", () => {
    const planted = z.object({ pick: z.union([z.strictObject({ a: z.string() }), z.string()]) });

    expect(unionsIn(planted)).toEqual([{ arms: 2, strictArms: 1 }]);
  });
});

describe("parseArtifactBytes", () => {
  it("reports bytes that were never JSON as one issue naming the format", () => {
    const parsed = parseArtifactBytes("{ not json");

    expect(parsed.ok).toBe(false);
    if (parsed.ok) {
      return;
    }
    // The distinction the CLI's report keeps: "these bytes were never a document" is not a
    // schema problem with a path, so it is told apart by the issue rather than by a
    // second failure arm.
    expect(parsed.issues).toHaveLength(1);
    expect(parsed.issues[0]).toMatchObject({
      code: "invalid_format",
      format: ARTIFACT_JSON_FORMAT,
      path: [],
    });
    // And it carries no copy of what it refused: the issue is a value three callers pass
    // around, the document behind it is untrusted and up to 32 MiB, and zod's own issues
    // carry no `input` either — the message is the whole diagnosis.
    expect(parsed.issues[0]).not.toHaveProperty("input");
  });

  it("keeps every schema issue rather than collapsing them to one word", () => {
    const broken = validArtifact({
      repo: "repos/app",
      comments: [
        { file: "src/a.ts", side: "sideways", startLine: 10, endLine: 12, body: "look here" },
      ],
    });
    const parsed = parseArtifactBytes(JSON.stringify(broken));

    expect(parsed.ok).toBe(false);
    if (parsed.ok) {
      return;
    }
    expect(parsed.issues.length).toBeGreaterThan(1);
    expect(parsed.issues.map((issue) => issue.path.join("."))).toContain("comments.0.side");
  });

  it("answers with the parsed artifact, defaults filled, for a valid one", () => {
    const parsed = parseArtifactBytes(JSON.stringify(validArtifact({ layers: [], comments: [] })));

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.artifact.repo).toBe("/repos/app");
    expect(parsed.artifact.comments).toEqual([]);
    expect(parsed.artifact.layers).toEqual([]);
  });
});

describe("pinReview", () => {
  // The whole availability rule as a table: what this machine has (the check main ran) against
  // whether the artifact carries a patch.
  const AUTHORED = { path: "/home/box/app", name: "app" };
  const LOCAL = { path: "/work/app", name: "app" };
  const PATCH = "diff --git a/src/a.ts b/src/a.ts\n";
  const withPatch = {
    repo: AUTHORED,
    base: "main",
    head: SHA_40,
    patch: PATCH,
    reviewedHead: null,
    pr: null,
  };
  const refsOnly = { ...withPatch, patch: null };
  const REFS = { kind: "refs", base: "main", head: SHA_40 };
  const FROZEN = { kind: "frozenPatch", patch: PATCH };
  const NOT_A_REPO = { code: "notARepo", path: AUTHORED.path } as const;

  it("goes live whenever the repo and refs are here, whether or not a patch rides along", () => {
    for (const origin of [withPatch, refsOnly]) {
      expect(pinReview(origin, { kind: "live", repo: LOCAL })).toEqual({
        ok: true,
        repo: LOCAL,
        reviewDiff: REFS,
      });
    }
  });

  it("opens off the patch when the repo is not here, keeping the authored path as its label", () => {
    expect(pinReview(withPatch, { kind: "repoMissing", failure: NOT_A_REPO })).toEqual({
      ok: true,
      repo: AUTHORED,
      reviewDiff: FROZEN,
    });
  });

  it("opens off the patch on a checkout that lacks the refs, or whose refs spell another diff", () => {
    const expected = { ok: true, repo: LOCAL, reviewDiff: FROZEN };
    expect(pinReview(withPatch, { kind: "refsMissing", repo: LOCAL, missing: [SHA_40] })).toEqual(
      expected,
    );
    expect(pinReview(withPatch, { kind: "patchDiffers", repo: LOCAL })).toEqual(expected);
  });

  it("fails a refs-only review with no repo here, carrying git's own reason", () => {
    expect(pinReview(refsOnly, { kind: "repoMissing", failure: NOT_A_REPO })).toEqual({
      ok: false,
      failure: { code: "repoUnavailable", reason: NOT_A_REPO },
    });
  });

  it("fails a refs-only review whose refs are missing, naming them", () => {
    expect(pinReview(refsOnly, { kind: "refsMissing", repo: LOCAL, missing: [SHA_40] })).toEqual({
      ok: false,
      failure: { code: "refsUnavailable", missing: [SHA_40] },
    });
  });

  it("counts an empty embedded patch as no patch at all", () => {
    expect(
      pinReview({ ...withPatch, patch: "" }, { kind: "repoMissing", failure: NOT_A_REPO }).ok,
    ).toBe(false);
  });
});

describe("repoDisplayName", () => {
  // The recents list names a repo beside the tab that opening it produces, so both call
  // this rather than each deriving the name — including the fallback, which used to be a
  // hand-written `|| artifact.repo` at the list's call site.
  it("is the last non-empty segment of the work-tree toplevel", () => {
    expect(repoDisplayName("/repos/app")).toBe("app");
    expect(repoDisplayName("/repos/app/")).toBe("app");
    expect(repoDisplayName("/repos//app")).toBe("app");
  });

  it("answers with the path itself when it has no segment to take", () => {
    expect(repoDisplayName("/")).toBe("/");
    expect(repoDisplayName("")).toBe("");
  });
});

describe("the comment vocabulary", () => {
  const anchor = { file: "src/a.ts", side: "additions", startLine: 10, endLine: 12 } as const;

  it("admits a comment carrying none of the three — the shape every review before them had", () => {
    expect(ReviewComment.safeParse({ ...anchor, body: "why" }).success).toBe(true);
  });

  it("parses all three and leaves an absent one absent rather than defaulted", () => {
    const parsed = ReviewComment.parse({
      ...anchor,
      body: "why",
      tag: "perf",
      severity: "blocking",
    });
    expect(parsed.tag).toBe("perf");
    expect(parsed.severity).toBe("blocking");
    // Not "" and not "minor": an unset field is unset, which is what lets a renderer draw
    // nothing rather than a pill the author never asked for.
    expect(parsed.evidence).toBeUndefined();
    expect("evidence" in parsed).toBe(false);
  });

  it("refuses an over-long tag at the tag, so `rvw emit` can name the field to fix", () => {
    const parsed = ReviewComment.safeParse({ ...anchor, body: "why", tag: "x".repeat(25) });
    expect(parsed.success).toBe(false);
    expect(parsed.success ? [] : parsed.error.issues.map((issue) => issue.path)).toEqual([["tag"]]);
  });

  it("refuses a severity outside the closed three rather than dropping it", () => {
    // The whole point of the closed axis: a review that writes `P0` is told so at emit,
    // instead of shipping an artifact whose severity silently vanished.
    const parsed = ReviewComment.safeParse({ ...anchor, body: "why", severity: "P0" });
    expect(parsed.success).toBe(false);
    expect(parsed.success ? [] : parsed.error.issues.map((issue) => issue.path)).toEqual([
      ["severity"],
    ]);
  });

  it("refuses an empty tag, evidence or postable — an absent key is how you say you have none", () => {
    expect(ReviewComment.safeParse({ ...anchor, body: "why", tag: "" }).success).toBe(false);
    expect(ReviewComment.safeParse({ ...anchor, body: "why", evidence: "" }).success).toBe(false);
    expect(ReviewComment.safeParse({ ...anchor, body: "why", postable: "" }).success).toBe(false);
  });

  it("parses postable beside the body, and leaves it absent on a comment that has none", () => {
    const parsed = ReviewComment.parse({ ...anchor, body: "why", postable: "for the author" });
    expect(parsed.postable).toBe("for the author");
    expect("postable" in ReviewComment.parse({ ...anchor, body: "why" })).toBe(false);
  });

  it("keeps the three off ReviewAnchor, which the validator and coverage report on", () => {
    // `AnchorSpan` is four fields and must stay four: a layer range is an anchor too, and
    // nothing in the gate or the coverage report should learn what a tag is.
    expect(Object.keys(ReviewAnchor.parse(anchor))).toEqual([
      "file",
      "side",
      "startLine",
      "endLine",
    ]);
  });

  it("matches the three reserved words case-insensitively, and nothing else", () => {
    expect(reservedTag("pre-existing")).toBe("pre-existing");
    expect(reservedTag("Decision")).toBe("decision");
    expect(reservedTag("  QUESTION ")).toBe("question");
    expect(reservedTag("perf")).toBeNull();
    expect(reservedTag("pre existing")).toBeNull();
    expect(reservedTag(undefined)).toBeNull();
  });
});

describe("a layer range's note", () => {
  const anchor = { file: "src/a.ts", side: "additions", startLine: 10, endLine: 20 } as const;

  it("parses on a layer range and rides through the artifact untouched", () => {
    const artifact = ReviewArtifact.parse(
      validArtifact({
        layers: [{ label: "Wire the library", ranges: [{ ...anchor, note: "the contract" }] }],
      }),
    );
    expect(artifact.layers[0]?.ranges[0]?.note).toBe("the contract");
  });

  it("is dropped from a comment rather than admitted — a comment already has a body", () => {
    // The field is `.extend()`ed onto the layer range alone, so a note written on a comment
    // is an unknown key on a plain object: dropped, exactly like any other typo there. The
    // point is that no second place to write prose about a finding comes into existence.
    const parsed = ReviewComment.parse({ ...anchor, body: "why", note: "not a place for this" });
    expect("note" in parsed).toBe(false);
  });

  it("leaves ReviewAnchor itself at four fields — the type every locator is reported as", () => {
    // `AnchorSpan` is what the validator's problems and coverage's uncovered spans are, and
    // neither has any business carrying a sentence. Pinned separately from the comment
    // vocabulary's copy of this assertion because a note is the field most likely to be
    // "simplified" up onto the anchor by someone who has just read the layer schema.
    expect(Object.keys(ReviewAnchor.parse(anchor))).toEqual([
      "file",
      "side",
      "startLine",
      "endLine",
    ]);
  });

  it("refuses an over-long note at the note, so `rvw emit` can name the field to fix", () => {
    const parsed = ReviewLayerRange.safeParse({ ...anchor, note: "x".repeat(121) });
    expect(parsed.success).toBe(false);
    expect(parsed.success ? [] : parsed.error.issues.map((issue) => issue.path)).toEqual([
      ["note"],
    ]);
  });

  it("refuses an empty note — an absent key is how you say you have none", () => {
    expect(ReviewLayerRange.safeParse({ ...anchor, note: "" }).success).toBe(false);
    expect(ReviewLayerRange.parse(anchor).note).toBeUndefined();
  });
});

describe("the overview verdict", () => {
  const overview = { title: "Back off per host", body: "why it is shaped this way" };

  it("parses the three words and refuses a fourth", () => {
    for (const verdict of ["ready", "caution", "blocked"]) {
      expect(ReviewOverview.parse({ ...overview, verdict }).verdict).toBe(verdict);
    }
    // Not a score, and not somebody else's vocabulary: an artifact that writes one is told
    // so at emit rather than opening with the claim silently gone.
    expect(ReviewOverview.safeParse({ ...overview, verdict: "approved" }).success).toBe(false);
    expect(ReviewOverview.safeParse({ ...overview, verdict: 4 }).success).toBe(false);
  });

  it("is optional, and absent stays absent", () => {
    const parsed = ReviewOverview.parse(overview);
    expect(parsed.verdict).toBeUndefined();
    expect("verdict" in parsed).toBe(false);
  });

  it("reaches the imported review verbatim — the app derives nothing about it", () => {
    const result = importReview(
      JSON.stringify(validArtifact({ overview: { ...overview, verdict: "caution" } })),
      fixedStamp(),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    // The doc rides through import untouched, like `patch` and the refs beside it: the one
    // authored judgement in the artifact is never recomputed, re-derived or defaulted.
    expect(result.review.overview?.verdict).toBe("caution");
  });

  it("drops an unknown key rather than refusing the doc — how an older build reads one", () => {
    // `ReviewOverview` is a plain `z.object`, unlike `ReviewArtifact` and `ReviewLayerInput`,
    // and that is the whole compatibility story for this field: a build that predates the
    // verdict opens a review carrying one and simply does not show it, where the same
    // artifact carrying `skim` or `reviewedHead` would be refused outright. Asserted with a
    // key no schema will ever know, so the claim stays true once `verdict` is old news.
    const parsed = ReviewOverview.parse({ ...overview, fromTheFuture: "a later field" });
    expect("fromTheFuture" in parsed).toBe(false);
  });
});

describe("the overview's because and about", () => {
  const overview = {
    title: "Back off per host",
    body: "why it is shaped this way",
    verdict: "caution",
    because: "One host's failures still slow every other host.",
    about: "Retries now back off per host, so one slow host no longer holds the queue.",
  };

  it("reach the imported review verbatim, with nothing left out", () => {
    const result = importReview(JSON.stringify(validArtifact({ overview })), fixedStamp());
    expect(result.ok && result.review.overview).toEqual(overview);
    expect(result.ok && result.review.leftOut).toBeUndefined();
  });

  it("are kept beside a guided build's lede, which is folded into the body as before", () => {
    const { body: _body, ...keys } = overview;
    const result = importReview(
      JSON.stringify(validArtifact({ overview: { ...keys, lede: "The lede." } })),
      fixedStamp(),
    );
    expect(result.ok && result.review.overview).toEqual({ ...keys, body: "The lede." });
    expect(result.ok && result.review.leftOut).toBeUndefined();
  });

  it("are optional, and absent stays absent", () => {
    const parsed = ReviewOverview.parse({ title: "t", body: "b" });
    expect(Object.keys(parsed)).toEqual(["title", "body"]);
  });
});

describe("the pull request a review is of", () => {
  const PR = { host: "github.com", owner: "acme", repo: "widgets", number: 42 } as const;

  it("parses on the artifact and reaches the imported review and its origin verbatim", () => {
    const result = importReview(JSON.stringify(validArtifact({ pr: PR })), fixedStamp());
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.review.pr).toEqual(PR);
    // The origin is what the session keeps of the artifact, and the card's GitHub link and
    // the export both read the pull request from there.
    expect(reviewOriginFor(result.review, null).pr).toEqual(PR);
  });

  it("takes the worktree's pull request only when the artifact names none", () => {
    const WORKTREE_PR = { host: "github.com", owner: "acme", repo: "widgets", number: 7 } as const;
    const named = importReview(JSON.stringify(validArtifact({ pr: PR })), fixedStamp());
    const unnamed = importReview(JSON.stringify(validArtifact()), fixedStamp());
    if (!named.ok || !unnamed.ok) {
      throw new Error("the fixture artifacts must import");
    }
    expect(reviewOriginFor(named.review, WORKTREE_PR).pr).toEqual(PR);
    expect(reviewOriginFor(unnamed.review, WORKTREE_PR).pr).toEqual(WORKTREE_PR);
    expect(reviewOriginFor(unnamed.review, null).pr).toBeNull();
  });

  it("models an artifact that names none as null, never undefined", () => {
    const result = importReview(JSON.stringify(validArtifact()), fixedStamp());
    expect(result.ok && result.review.pr).toBe(null);
  });

  it("refuses a host it does not know, a bad owner, and a number that is not a PR's", () => {
    for (const pr of [
      { ...PR, host: "gitlab.com" },
      { ...PR, owner: "../etc" },
      { ...PR, repo: ".." },
      { ...PR, number: 0 },
      { ...PR, number: 1.5 },
    ]) {
      expect(ReviewArtifact.safeParse(validArtifact({ pr })).success).toBe(false);
    }
  });

  it("parses a persisted origin from before the field, as one that names no pull request", () => {
    // `.default(null)`, the `reviewedHead` precedent: a session written by an older build has
    // no `pr` key, and must still parse strictly rather than lose its whole origin.
    const origin = ReviewOrigin.parse({
      repo: { path: "/repos/app", name: "app" },
      base: "main",
      head: SHA_40,
      patch: null,
    });
    expect(origin.pr).toBe(null);
    expect(origin.reviewedHead).toBe(null);
  });
});
