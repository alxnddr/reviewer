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

const KEY_NOTES: Readonly<Record<string, string>> = {
  title: "the overview's headline",
  because: "why the verdict is what it is, one line; needs verdict",
  about: "what the change does and why, one line",
  label: "the layer's name in the outline",
  summary: "one line under the label",
  ranges:
    "the lines the layer walks: a `ranges: |` block (below); a layer with no child layers needs one",
  at: "the place the finding is about, with lines (below)",
  tag: "free-form pill, e.g. bug, pre-existing, decision, question",
};

const FRONT_MATTER: readonly { file: string; keys: z.ZodObject }[] = [
  { file: REVIEW_MD, keys: OverviewKeys },
  { file: `${LAYERS_DIR}/NNN-slug.md`, keys: LayerKeys },
  { file: `${FINDINGS_DIR}/NNN-slug.md`, keys: FindingKeys },
];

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

export const QUOTE_FIRST = [
  "'",
  '"',
  "[",
  "]",
  "{",
  "}",
  "&",
  "*",
  "!",
  "|",
  ">",
  "%",
  "@",
  "`",
  "#",
  ",",
];

export const QUOTED_EXAMPLES: readonly { readonly written: string; readonly value: string }[] = [
  { written: '"Parse: headers"', value: "Parse: headers" },
  { written: '"Fix #12 first"', value: "Fix #12 first" },
  { written: `"'raw' stays quoted"`, value: "'raw' stays quoted" },
  { written: '"@owner asked for this"', value: "@owner asked for this" },
  { written: '"- not a list"', value: "- not a list" },
  { written: '"\\"Quoted\\" at the start"', value: '"Quoted" at the start' },
];

export const PLAIN_EXAMPLES = ["it's 100% a:b", 'say "hi"', "2024", "true", "x | y, -1 ?"];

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

function indented(text: string): string[] {
  return text.split("\n").map((line) => (line === "" ? "" : `  ${line}`));
}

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
    "Front matter: between a first line of --- and the next line of ---, one `key: value` per line.",
    "A value is read as the text written, except that it must be double-quoted when it holds `: ` or",
    "` #` (a tab counts as a space), ends in `:`, starts or ends with a space, starts with `- `, `? `",
    "or `: `, or starts with one of",
    `  ${QUOTE_FIRST.join(" ")}`,
    'Inside double quotes write \\" for " and \\\\ for \\. The add verbs quote what they write.',
    `  quoted: ${QUOTED_EXAMPLES.map((example) => example.written).join("   ")}`,
    `  plain:  ${PLAIN_EXAMPLES.join("   ")}`,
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
    "return or a byte order mark is refused; the overview's body, a finding's body, evidence or",
    "postable may not be empty.",
    "",
    `Example: ${FINDINGS_DIR}/030-empty-line-ends-header.md`,
    ...indented(CARD_FINDING),
    "",
    `Example: ${LAYERS_DIR}/010-the-parser.md`,
    ...indented(CARD_LAYER),
    "",
    "Write with rvw add, which places what it writes before writing it; a text comes on stdin:",
    "  rvw add finding src/parse.ts:40-44 -s important -t bug --evidence out.txt --postable author.md < body.md",
    "  rvw add layer 'The parser' --after 010 src/parse.ts:12-60 docs/format.md [--describe < text.md]",
    "  rvw add layer 'Everything else' --rest --skim",
    "  rvw add overview --title 'Parse: headers end early' --verdict caution --because '…' --about '…' < overview.md",
    "Edit by id: rvw add finding <new place> --replace 030 (body, -s, -t kept unless given; its",
    "<Finding> cards follow), rvw add layer 'Label' --replace 010, rvw add evidence 030 --replace.",
    "Then rvw check (it prints coverage until the overview is written; after, --coverage), rvw emit.",
  ];
}
