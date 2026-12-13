import * as z from "zod";
import { REVIEW_FORMAT } from "../src/shared/review-files/review-json";
import {
  FINDINGS_DIR,
  INDEX_MD,
  LAYERS_DIR,
  PATCH_DIFF,
  REVIEW_JSON,
  REVIEW_MD,
} from "../src/shared/review-files/names";
import { FindingKeys, LayerKeys, OverviewKeys } from "../src/shared/review-files/read";
import { ReviewLayerRange } from "../src/shared/review";

// What `rvw skills --brief` prints: the review folder's grammar on one screen — the layout, each
// file kind's front-matter keys with the values they take, the place syntax and the `ranges: |`
// block — for an agent that has written a review before and needs the spelling, not the guide.
//
// Read off the code wherever the code holds it, so the card cannot say what the reader refuses:
// the file names are `names.ts`'s constants, and each key row is read off the very zod object the
// folder reader parses that file's front matter with (`read.ts`'s `OverviewKeys`, `LayerKeys`,
// `FindingKeys`) through `z.toJSONSchema`, as `rvw components` reads tag attributes. What cannot
// be read off a schema — the place syntax, the block, the text rules — is written here once, and
// `grammar-card.test.ts` holds it: every example on the card reads back clean through the folder
// reader, every key and value of each schema is on it, and every `rvw` command it names routes.

/** The slice of JSON Schema a key row is read from, parsed rather than cast (zod's output; a shape
 * it stops producing should fail in a test, not print a wrong card). */
const KeysJsonSchema = z.object({
  properties: z.record(
    z.string(),
    z.object({
      enum: z.array(z.string()).optional(),
      const: z.string().optional(),
      maxLength: z.number().optional(),
    }),
  ),
  required: z.array(z.string()).default([]),
});

/** What a key takes, in the card's words, where the schema says no more than "a string". */
const KEY_NOTES: Readonly<Record<string, string>> = {
  title: "the overview's headline",
  label: "the layer's name in the outline",
  summary: "one line under the label",
  ranges: "the lines the layer walks: a `ranges: |` block (below)",
  at: "the place the finding is about, with lines (below)",
  tag: "free-form pill, e.g. bug, pre-existing, decision, question",
};

/** The file kinds whose front matter the card lists, each with the schema its reader parses. */
const FRONT_MATTER: readonly { file: string; keys: z.ZodObject }[] = [
  { file: REVIEW_MD, keys: OverviewKeys },
  { file: `${LAYERS_DIR}/NNN-slug.md`, keys: LayerKeys },
  { file: `${FINDINGS_DIR}/NNN-slug.md`, keys: FindingKeys },
];

/** One key as a card row: name, required or not, and what it takes. */
function keyRow(
  name: string,
  property: z.infer<typeof KeysJsonSchema>["properties"][string],
  required: boolean,
): string {
  const takes = property.enum?.join(" | ") ?? property.const ?? KEY_NOTES[name] ?? "text";
  const cap = property.maxLength === undefined ? "" : `, at most ${property.maxLength} characters`;
  return `    ${name.padEnd(9)}${required ? "required" : "optional"}: ${takes}${cap}`;
}

function frontMatterLines(): string[] {
  return FRONT_MATTER.flatMap(({ file, keys }) => {
    const schema = KeysJsonSchema.parse(z.toJSONSchema(keys, { io: "input" }));
    return [
      `  ${file}`,
      ...Object.entries(schema.properties).map(([name, property]) =>
        keyRow(name, property, schema.required.includes(name)),
      ),
    ];
  });
}

/** A finding as the card shows it: the example `grammar-card.test.ts` reads back through the
 * folder reader, so the card's own spelling is one the reader takes. */
export const CARD_FINDING = [
  "---",
  "at: src/parse.ts:40-44",
  "severity: important",
  "tag: bug",
  "---",
  "**An empty line ends the header early**",
  "",
  "The loop stops at the first blank line, so …",
].join("\n");

/** A layer as the card shows it, held the same way. */
export const CARD_LAYER = [
  "---",
  "label: The parser",
  "summary: Headers are read line by line",
  "ranges: |",
  "  src/parse.ts:12-60 | the loop: names, values # kept as written",
  "  src/parse.ts:8-9@deletions",
  "  docs/format.md",
  "---",
  "Read this first: the loop is where the change is.",
].join("\n");

/** An example's lines under a heading, a blank line left blank. */
function indented(text: string): string[] {
  return text.split("\n").map((line) => (line === "" ? "" : `  ${line}`));
}

/** The card, one line per element. */
export function grammarCard(): string[] {
  return [
    `A review is a folder (format ${REVIEW_FORMAT}). rvw init writes the draft at .rvw/review/; rvw check reads it; rvw emit seals it.`,
    "",
    "Layout",
    `  ${REVIEW_JSON.padEnd(34)}written by rvw: the range and the commits it is pinned to`,
    `  ${REVIEW_MD.padEnd(34)}the overview: front matter, then its body`,
    `  ${`${LAYERS_DIR}/NNN-slug.md`.padEnd(34)}a layer: front matter, then its description (may be empty)`,
    `  ${`${LAYERS_DIR}/NNN-slug/${INDEX_MD}`.padEnd(34)}a layer with children, which sit beside it in NNN-slug/`,
    `  ${`${FINDINGS_DIR}/NNN-slug.md`.padEnd(34)}a finding: front matter, then its body`,
    `  ${`${FINDINGS_DIR}/NNN-slug.evidence.md`.padEnd(34)}optional: the finding's evidence, verbatim, no front matter`,
    `  ${`${FINDINGS_DIR}/NNN-slug.postable.md`.padEnd(34)}optional: the finding as posted to the PR's author, no front matter`,
    `  ${PATCH_DIFF.padEnd(34)}written by rvw emit --embed-patch, never by hand`,
    "  NNN is the order (010, 020, …: sparse, so 015 goes between); the slug is lower-case a-z, 0-9 and -.",
    "",
    "Front matter: between a first line of --- and the next line of ---, one `key: value` per line,",
    "each value read as the text written: no quotes needed, and ` #` would start a comment, which is refused.",
    ...frontMatterLines(),
    "",
    "Places",
    "  path:12                  one line, new side",
    "  path:12-30               lines 12 to 30, new side",
    "  path:12-30@deletions     the old side (removed lines)",
    "  A place sits inside one hunk of a file in the diff; rvw diff --numbered prints the numbers.",
    "",
    "ranges: |  (one item per line, indented two spaces)",
    "  a place, or a path alone for every changed line of the file (a draft only),",
    `  then optionally \` | \` and a note of at most ${ReviewLayerRange.shape.note.unwrap().maxLength ?? 0} characters, kept as written.`,
    "",
    "Texts: everything after the closing --- is the text. One final newline is dropped; a carriage",
    "return or a byte order mark is refused; a body, evidence or postable may not be empty.",
    "",
    `Example: ${FINDINGS_DIR}/030-empty-line-ends-header.md`,
    ...indented(CARD_FINDING),
    "",
    `Example: ${LAYERS_DIR}/010-the-parser.md`,
    ...indented(CARD_LAYER),
    "",
    "Write with rvw add, which places what it writes before writing it; a text comes on stdin:",
    "  rvw add finding src/parse.ts:40-44 -s important -t bug < body.md",
    "  rvw add evidence 030 < out.txt",
    "  rvw add postable 030 < author.md",
    "  rvw add layer 'The parser' --after 010 src/parse.ts:12-60 docs/format.md [--describe < text.md]",
    "Then rvw check (--coverage prints the lines no layer has yet), and rvw emit.",
  ];
}
