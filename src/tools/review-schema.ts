import * as z from "zod";
import {
  FINDINGS_DIR,
  INDEX_MD,
  LAYERS_DIR,
  REVIEW_JSON,
  REVIEW_MD,
} from "../shared/review-files/names";
import { FindingKeys, LayerKeys, OverviewKeys } from "../shared/review-files/read";
import {
  DraftReviewJson,
  REVIEW_FORMAT,
  SealedReviewJson,
} from "../shared/review-files/review-json";

// The review folder (format 2), serialized for `rvw schema`: one entry per kind of file that holds
// structured data, each with a JSON Schema derived from the very zod object the folder reader
// parses it with — `review.json`'s two forms (`review-json.ts`), and each markdown file's front
// matter (`read.ts`'s `OverviewKeys`, `LayerKeys`, `FindingKeys`), the objects `rvw skills --brief`
// reads its key rows off. Front matter is read under YAML's failsafe schema, so every value is a
// string and the emitted types say so (`skim` is the string `"true"`, never a boolean). Two keys
// the reader reads apart are given their real spelling here instead of zod's: `ranges` (a block
// scalar, one item per line, or a list of strings) and `at` (a place). The reader refuses an unknown key when
// authoring, so every front-matter schema is closed. `review-schema.test.ts` runs the result
// through Ajv over the files `filesOfArtifact` writes, and over files the reader refuses, so the
// published shape and the read one cannot part.

/** An emitted JSON Schema document. */
type ReviewJsonSchema = z.core.JSONSchema.BaseSchema;

/** One kind of file in a review folder, and the JSON Schema of what it holds: `review.json`'s
 * document, or a markdown file's front matter (its text, after the front matter, is `text`). */
export type ReviewFolderFile = {
  readonly path: string;
  readonly holds: "json" | "frontMatter";
  readonly text: string | null;
  readonly schema: ReviewJsonSchema;
};

/** The folder form's document: what `rvw schema` prints by default. */
export type ReviewFolderSchema = {
  readonly title: string;
  readonly description: string;
  readonly format: typeof REVIEW_FORMAT;
  readonly files: readonly ReviewFolderFile[];
};

const FOLDER_DESCRIPTION = [
  "A Reviewer review folder, format 2: the form `rvw init` starts, `rvw add` writes and",
  "`rvw emit` seals. Each entry is one kind of file with structured data, and the JSON Schema of",
  "that data, derived from the zod objects the folder reader parses it with. A markdown file's",
  "front matter sits between a first line of `---` and the next line of `---`, is read as YAML",
  "under the failsafe schema (every value a string), and refuses a key not listed. Evidence",
  "(`NNN-slug.evidence.md`) and postable (`NNN-slug.postable.md`) files beside a finding are text",
  "only, and `patch.diff` is the embedded diff, bytes. A schema here is well-formed, not valid:",
  "whether a place sits inside a hunk of the diff is `rvw check`'s to say.",
].join(" ");

/** `ranges`, as the reader takes it: the `ranges: |` block tools write, or the list of
 * double-quoted items they write when an item will not fit one line of the block (edge spaces, a
 * line break). */
const RANGES_SCHEMA: ReviewJsonSchema = {
  anyOf: [
    { type: "string", description: "A `ranges: |` block, one item per line." },
    { type: "array", items: { type: "string" }, description: "One item per element." },
  ],
  description:
    "The lines the layer walks. Each item is a place (`path:12-30`, `path:12-30@deletions`) or, in a draft, a path alone for every changed line of the file, then optionally ` | ` and a note of at most 120 characters.",
};

const AT_SCHEMA: ReviewJsonSchema = {
  type: "string",
  description: "A place with lines: `path:12`, `path:12-30` or `path:12-30@deletions`.",
};

/** A front-matter object's schema, closed, with `overrides` replacing the keys the reader reads
 * apart from zod. */
function frontMatterSchema(
  keys: z.ZodObject,
  overrides: Readonly<Record<string, ReviewJsonSchema>>,
): ReviewJsonSchema {
  const schema = z.toJSONSchema(keys, { target: "draft-2020-12", io: "input" });
  return {
    ...schema,
    properties: { ...schema.properties, ...overrides },
    additionalProperties: false,
  };
}

function jsonSchemaOf(schema: z.ZodType): ReviewJsonSchema {
  return z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" });
}

/** The review folder's files and their schemas, in the order the layout lists them. */
export function reviewFolderSchema(): ReviewFolderSchema {
  const layer = frontMatterSchema(LayerKeys, { ranges: RANGES_SCHEMA });
  const layerText = "the layer's description (document tier); may be empty";
  return {
    title: "Reviewer review folder",
    description: FOLDER_DESCRIPTION,
    format: REVIEW_FORMAT,
    files: [
      {
        path: `${REVIEW_JSON} (a draft, from rvw init)`,
        holds: "json",
        text: null,
        schema: jsonSchemaOf(DraftReviewJson),
      },
      {
        path: `${REVIEW_JSON} (sealed, from rvw emit)`,
        holds: "json",
        text: null,
        schema: jsonSchemaOf(SealedReviewJson),
      },
      {
        path: REVIEW_MD,
        holds: "frontMatter",
        text: "the overview's body (document tier)",
        schema: frontMatterSchema(OverviewKeys, {}),
      },
      { path: `${LAYERS_DIR}/NNN-slug.md`, holds: "frontMatter", text: layerText, schema: layer },
      {
        path: `${LAYERS_DIR}/NNN-slug/${INDEX_MD}`,
        holds: "frontMatter",
        text: layerText,
        schema: layer,
      },
      {
        path: `${FINDINGS_DIR}/NNN-slug.md`,
        holds: "frontMatter",
        text: "the finding's body (comment tier)",
        schema: frontMatterSchema(FindingKeys, { at: AT_SCHEMA }),
      },
    ],
  };
}
