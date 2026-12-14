import Ajv2020 from "ajv/dist/2020";
import type { ValidateFunction } from "ajv";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { MAX_ABOUT_LENGTH } from "../shared/review";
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
import { reviewFolderSchema, type ReviewFolderFile } from "./review-schema";

// The emitted schema is only worth emitting if a real third-party validator enforces it: Ajv compiles each file kind's schema, and it must accept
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
