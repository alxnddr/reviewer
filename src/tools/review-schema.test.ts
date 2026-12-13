import Ajv2020 from "ajv/dist/2020";
import type { ValidateFunction } from "ajv";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { MAX_ABOUT_LENGTH, MAX_BECAUSE_LENGTH, ReviewArtifact } from "../shared/review";
import {
  EDGES_ARTIFACT,
  GENERATED_SEEDS,
  generatedArtifact,
} from "../shared/review-files/fixtures";
import { classifyPath } from "../shared/review-files/names";
import { readReviewFiles } from "../shared/review-files/read";
import { DraftReviewJson } from "../shared/review-files/review-json";
import { splitFrontMatter } from "../shared/review-files/text";
import { filesOfArtifact } from "../shared/review-files/write";
import {
  reviewArtifactJsonSchema,
  reviewFolderSchema,
  type ReviewFolderFile,
} from "./review-schema";

// The emitted schema is only worth emitting if a real third-party validator enforces it,
// so these tests compile it with Ajv rather than inspecting its keys. Where the schema and
// the zod contract *must* diverge (the cross-field range rule), that divergence is asserted
// in both directions — the schema documents it, zod rejects it — so a future zod release
// that starts serializing refinements makes the "schema accepts it" assertion fail loudly
// rather than leaving a stale comment behind.

const VALID = {
  repo: "/repo",
  base: "main",
  head: "feature",
  patch: "diff --git a/a.ts b/a.ts\n",
  comments: [{ file: "a.ts", side: "additions", startLine: 2, endLine: 4, body: "why" }],
  layers: [
    {
      label: "One",
      summary: "first",
      ranges: [{ file: "a.ts", side: "additions", startLine: 2, endLine: 4 }],
    },
  ],
};

function compiled(): ValidateFunction {
  // `strict: false` because zod emits `additionalProperties` alongside `oneOf` branches,
  // which Ajv's strict mode flags as a schema-authoring smell rather than an error.
  return new Ajv2020({ strict: false }).compile(reviewArtifactJsonSchema());
}

describe("reviewArtifactJsonSchema", () => {
  it("accepts a valid artifact", () => {
    expect(compiled()(VALID)).toBe(true);
    expect(ReviewArtifact.safeParse(VALID).success).toBe(true);
  });

  it('rejects side:"old" — the wire word an agent is most likely to guess wrong', () => {
    const artifact = {
      ...VALID,
      comments: [{ file: "a.ts", side: "old", startLine: 2, endLine: 4, body: "why" }],
    };
    expect(compiled()(artifact)).toBe(false);
    expect(ReviewArtifact.safeParse(artifact).success).toBe(false);
  });

  it("rejects an unknown top-level key rather than silently ignoring it", () => {
    expect(compiled()({ ...VALID, submitted: true })).toBe(false);
    expect(ReviewArtifact.safeParse({ ...VALID, submitted: true }).success).toBe(false);
  });

  it("describes what may be *written*: only repo/base/head are required", () => {
    // The schema is what an authoring agent writes against, so it must not demand the keys
    // the parse fills in — an artifact with no comments, or a layer with no children, is
    // written by leaving them out, and the schema has to say so.
    const schema = reviewArtifactJsonSchema();
    expect(schema.required).toEqual(["repo", "base", "head"]);
    expect(compiled()({ repo: "/repo", base: "main", head: "feature" })).toBe(true);
    expect(compiled()({ ...VALID, layers: [{ label: "Bare" }] })).toBe(true);
  });

  it("carries the recursive layer through $defs, so `children` nests to any depth", () => {
    expect(
      compiled()({
        ...VALID,
        layers: [{ label: "Group", children: [{ label: "Inner", children: [{ label: "Deep" }] }] }],
      }),
    ).toBe(true);
  });

  it("documents the descending-range rule it structurally cannot enforce, which zod enforces", () => {
    const descending = {
      ...VALID,
      comments: [{ file: "a.ts", side: "additions", startLine: 9, endLine: 4, body: "why" }],
    };
    // JSON Schema has no keyword relating two sibling properties, so the emitted document
    // cannot reject this. The contract does — which is why `rvw check` is the authority.
    expect(compiled()(descending)).toBe(true);
    expect(ReviewArtifact.safeParse(descending).success).toBe(false);

    // ...and the rule an agent must honor is stated in the schema it authors against.
    const schema = reviewArtifactJsonSchema();
    expect(JSON.stringify(schema)).toContain("endLine must be greater than or equal to startLine");
    expect(schema.description).toContain("`rvw check`");
  });

  it("publishes the two optional fields an author writes by hand: a range note and a verdict", () => {
    // `rvw schema` is what the authoring skill names as the authority on field rules, so a
    // field the app reads and the published document does not describe is a field agents
    // will not write. Both are checked through the compiled validator rather than by looking
    // for a key, since an agent's own validator is what would reject them.
    const annotated = {
      ...VALID,
      overview: { title: "Back off per host", body: "why", verdict: "caution" },
      layers: [
        {
          label: "One",
          ranges: [
            { file: "a.ts", side: "additions", startLine: 2, endLine: 4, note: "read first" },
          ],
        },
      ],
    };
    expect(compiled()(annotated)).toBe(true);
    expect(ReviewArtifact.safeParse(annotated).success).toBe(true);

    // A verdict outside the closed three is refused by both, so an agent authoring against
    // the document alone learns the vocabulary is not open before it emits.
    expect(compiled()({ ...VALID, overview: { title: "t", body: "b", verdict: "approved" } })).toBe(
      false,
    );

    // ...and each carries the one rule its type cannot say. Not the advice on when to write
    // one: that is the skill's, and the descriptions were cut back to the rule on purpose.
    const document = JSON.stringify(reviewArtifactJsonSchema());
    expect(document).toContain("only the first note is shown");
    expect(document).toContain("Its reason goes in `because`");
  });

  it("publishes the verdict's because and the change's about, each one line under its cap", () => {
    const overview = {
      title: "t",
      body: "b",
      verdict: "caution",
      because: "One bug drops an upload on restart.",
      about: "Retries back off per host.",
    };
    expect(compiled()({ ...VALID, overview })).toBe(true);
    expect(ReviewArtifact.safeParse({ ...VALID, overview }).success).toBe(true);
    for (const refused of [
      { ...overview, about: "a".repeat(MAX_ABOUT_LENGTH + 1) },
      { ...overview, because: "b".repeat(MAX_BECAUSE_LENGTH + 1) },
      { ...overview, about: "two\nlines" },
      { ...overview, because: "a\rb" },
      { ...overview, about: "" },
    ]) {
      expect({ refused, schemaSays: compiled()({ ...VALID, overview: refused }) }).toEqual({
        refused,
        schemaSays: false,
      });
      expect(ReviewArtifact.safeParse({ ...VALID, overview: refused }).success).toBe(false);
    }
    const document = JSON.stringify(reviewArtifactJsonSchema());
    expect(document).toContain("Needs `verdict`: the gate refuses `because` without one.");
    expect(document).toContain("No file reference or tag is read in it");
  });

  it("publishes a comment's postable text, and the one rule about who it is written to", () => {
    // The field an agent writes for the change's author. Absent from the published document,
    // an agent reviewing a pull request would put that text in `body` — the one field the app
    // never posts.
    const postable = {
      ...VALID,
      comments: [
        {
          file: "a.ts",
          side: "additions",
          startLine: 2,
          endLine: 4,
          body: "why",
          postable: "Could this await the write before it returns?",
        },
      ],
    };
    expect(compiled()(postable)).toBe(true);
    expect(ReviewArtifact.safeParse(postable).success).toBe(true);
    expect(JSON.stringify(reviewArtifactJsonSchema())).toContain(
      "never refers to the agent, the review, the evidence or the tour",
    );
  });

  it("is derived from the contract, not hand-written: every artifact key appears in the schema", () => {
    const properties = reviewArtifactJsonSchema().properties ?? {};
    expect(Object.keys(properties).toSorted()).toEqual([
      "base",
      "comments",
      "head",
      "layers",
      "overview",
      "patch",
      "pr",
      "repo",
      "reviewedHead",
    ]);
  });

  it("publishes the pull request, says who writes it, and refuses a host it does not know", () => {
    const pr = { host: "github.com", owner: "acme", repo: "widgets", number: 42 };
    expect(compiled()({ ...VALID, pr })).toBe(true);
    expect(ReviewArtifact.safeParse({ ...VALID, pr }).success).toBe(true);

    const gitlab = { ...VALID, pr: { ...pr, host: "gitlab.com" } };
    expect(compiled()(gitlab)).toBe(false);
    expect(ReviewArtifact.safeParse(gitlab).success).toBe(false);

    expect(JSON.stringify(reviewArtifactJsonSchema())).toContain("fills this in from `--pr`");
  });
});

// The folder schema is held the same way: Ajv compiles each file kind's schema, and it must accept
// every file `filesOfArtifact` writes (the bytes `rvw emit` seals) and refuse what the folder
// reader refuses. Front matter is parsed as the reader parses it, YAML under the failsafe schema,
// so a value the schema calls a string is the string the reader sees.

const FOLDER = reviewFolderSchema();

/** The entry for the file at `path`, by what `classifyPath` says it is. */
function folderEntry(path: string, draft: boolean): ReviewFolderFile | undefined {
  const kind = classifyPath(path);
  const wanted = ((): string => {
    switch (kind.kind) {
      case "reviewJson":
        return draft
          ? "review.json (a draft, from rvw init)"
          : "review.json (sealed, from rvw emit)";
      case "reviewMd":
        return "review.md";
      case "layer":
        return kind.stem === null ? "layers/NNN-slug/index.md" : "layers/NNN-slug.md";
      case "finding":
        return kind.part === "body" ? "findings/NNN-slug.md" : "";
      case "patch":
      case "tooDeep":
      case "ignored":
      case "unknown":
        return "";
    }
  })();
  return FOLDER.files.find((file) => file.path === wanted);
}

/** Each entry's validator, compiled once: Ajv compiles a schema to code, which costs far more
 * than a validation, and the round-trip test validates a few thousand files. */
const FOLDER_VALIDATORS = new Map(
  FOLDER.files.map((file) => [file, new Ajv2020({ strict: false }).compile(file.schema)]),
);

function folderValidator(entry: ReviewFolderFile): ValidateFunction {
  const validate = FOLDER_VALIDATORS.get(entry);
  if (validate === undefined) {
    throw new Error(`no validator for ${entry.path}`);
  }
  return validate;
}

/** A file's structured data: `review.json`'s document, or a markdown file's front matter. */
function dataOf(entry: ReviewFolderFile, text: string): unknown {
  if (entry.holds === "json") {
    return JSON.parse(text) as unknown;
  }
  const split = splitFrontMatter("x.md", text);
  return split.ok ? (parse(split.split.yaml, { schema: "failsafe" }) as unknown) : null;
}

describe("reviewFolderSchema", () => {
  it("names a file kind for every path the folder reader gives structured data", () => {
    const paths = [
      ["review.json", true],
      ["review.json", false],
      ["review.md", false],
      ["layers/010-a.md", false],
      ["layers/010-a/index.md", false],
      ["findings/010-a.md", false],
    ] as const;
    const found = paths.map(([path, draft]) => folderEntry(path, draft)?.path);
    expect(found).toEqual(FOLDER.files.map((file) => file.path));
  });

  it("accepts every file filesOfArtifact writes, for the edge cases and generated reviews", () => {
    const decoder = new TextDecoder();
    for (const artifact of [
      EDGES_ARTIFACT,
      ...GENERATED_SEEDS.slice(0, 40).map((seed) => generatedArtifact(seed)),
    ]) {
      for (const [path, bytes] of filesOfArtifact(artifact)) {
        const entry = folderEntry(path, false);
        if (entry === undefined) {
          continue;
        }
        const validate = folderValidator(entry);
        expect({ path, valid: validate(dataOf(entry, decoder.decode(bytes))) }).toEqual({
          path,
          valid: true,
        });
      }
    }
  });

  it("accepts the draft review.json rvw init writes, and refuses a sealed key in it", () => {
    const sha = "a".repeat(40);
    const draft = {
      format: 2,
      repo: "/repo",
      base: "main",
      head: "feature",
      pinned: { base: sha, head: sha },
    };
    const entry = folderEntry("review.json", true);
    expect(entry === undefined ? false : folderValidator(entry)(draft)).toBe(true);
    expect(DraftReviewJson.safeParse(draft).success).toBe(true);
    const sealedKey = { ...draft, digest: `sha256:${"0".repeat(64)}` };
    expect(entry === undefined ? true : folderValidator(entry)(sealedKey)).toBe(false);
    expect(DraftReviewJson.safeParse(sealedKey).success).toBe(false);
  });

  it("refuses the front matter the folder reader refuses", () => {
    const refused: readonly (readonly [string, string])[] = [
      ["review.md", "---\ntitle: T\nverdict: maybe\n---\nBody.\n"],
      ["review.md", "---\ntitle: T\nauthor: me\n---\nBody.\n"],
      ["review.md", `---\ntitle: T\nabout: ${"a".repeat(MAX_ABOUT_LENGTH + 1)}\n---\nBody.\n`],
      ["review.md", '---\ntitle: T\nbecause: "two\\nlines"\n---\nBody.\n'],
      ["review.md", '---\ntitle: T\nabout: ""\n---\nBody.\n'],
      ["layers/010-a.md", "---\nlabel: A\nskim: yes\n---\n"],
      ["findings/010-a.md", "---\nat: a.ts:1\nseverity: urgent\n---\nBody.\n"],
      ["findings/010-a.md", "---\nseverity: minor\n---\nBody.\n"],
    ];
    const json = new TextEncoder().encode(
      `${JSON.stringify({ format: 2, repo: "/r", base: "m", head: "f" })}\n`,
    );
    for (const [path, text] of refused) {
      const entry = folderEntry(path, false);
      const schemaSays = entry === undefined ? null : folderValidator(entry)(dataOf(entry, text));
      const read = readReviewFiles(
        new Map([
          ["review.json", json],
          ...(path === "review.md"
            ? []
            : [["review.md", new TextEncoder().encode("---\ntitle: T\n---\nBody.\n")] as const]),
          [path, new TextEncoder().encode(text)],
        ]),
        "strict",
      );
      expect({ path, text, schemaSays, readerSays: read.ok }).toEqual({
        path,
        text,
        schemaSays: false,
        readerSays: false,
      });
    }
  });
});
