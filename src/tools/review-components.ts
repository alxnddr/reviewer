import * as z from "zod";
import {
  DOCUMENT_TAGS,
  TAG_NAMES,
  type TagChildren,
  type TagName,
  type TagPlacement,
} from "../shared/document-components";
import { DIAGRAM_FENCES, DIAGRAM_LANGUAGES, type DiagramLanguage } from "../shared/diagrams";
import { RELADRAW_GUIDE, RELADRAW_GUIDE_VERSION, type GuideSection } from "./reladraw-guide";

// What `rvw components` prints: the component catalog (`shared/document-components.ts`) as an
// author reads it — every tag, where it may stand, what it holds, its attributes and an example
// — plus the handful of rules that are true of every tag. Derived from the catalog, never
// written beside it, for the reason `rvw schema` is derived from the zod contract: the
// hand-written copy is the one that drifts. The attribute rows are read off each tag's own
// schema through `z.toJSONSchema`, so an enum gaining a value or an attribute gaining a
// description reaches the docs with no edit here.
//
// Pure and I/O-free like the rest of `src/tools/`: the CLI verb (`cli/commands/components.ts`)
// only writes what this returns.

/** One attribute as the docs state it. `values` is the closed set when the schema has one;
 * `default` is what an omitted attribute reads as. */
export type AttributeDoc = {
  name: string;
  required: boolean;
  values: string[] | null;
  default: string | null;
  description: string | null;
};

/** One tag as the docs state it — the `--json` element, and what the text form prints. */
export type ComponentDoc = {
  name: TagName;
  placement: TagPlacement;
  children: TagChildren;
  description: string;
  attributes: AttributeDoc[];
  example: string;
};

/** One diagram fence as the docs state it (`shared/diagrams.ts`'s `DIAGRAM_FENCES`). A diagram is
 * a fence rather than a tag, so it is listed beside the tags rather than among them. */
export type FenceDoc = {
  language: DiagramLanguage;
  description: string;
  /** Whether `rvw emit` / `rvw check` draw it before writing, and refuse one that does not draw. */
  checked: boolean;
  example: string;
};

/** The whole `--json` document: where tags may be written, the rules every tag follows, the
 * catalog, the fenced diagrams drawn in the same prose, and the reladraw cheat sheet
 * (`tools/reladraw-guide.ts`) for the version the gate draws with. */
export type ComponentCatalogDoc = {
  fields: string[];
  rules: string[];
  components: ComponentDoc[];
  fences: FenceDoc[];
  reladraw: { version: string; sections: readonly GuideSection[] };
};

/** The artifact fields that are document-tier prose — the only places a tag is read. Named as
 * a draft names them, since that is what an author is editing. */
const DOCUMENT_FIELDS = ["overview.body", "layers[].description"];

/** What is true of every tag, said once rather than per tag. Each line is a rule the gate
 * enforces (`tools/review-validator.ts`), stated as the way to write it. */
const RULES = [
  "Tags are read in overview.body and in a layer's description, nowhere else: a comment's body, evidence and postable stay plain markdown.",
  "A tag's name is PascalCase and from this list. HTML (<br>, <kbd>, <details>) is refused — write markdown instead.",
  "Attribute values are quoted strings: no {expressions}, no {...spreads}, no class or style. Inside a JSON string, quote them with single quotes — <Callout tone='risk'> — so nothing needs escaping; in a --body file either quote works.",
  "Inside a value, character references are decoded, the same for the check and the app: an apostrophe in a single-quoted value is &apos; (or &#39;) — title='the parser&apos;s fallback' — and a double quote in a double-quoted value is &quot;. There is no backslash escape: \\' ends the value. A <Chapter label> is matched against the label as decoded.",
  "A block tag starts on a line of its own. Its content is markdown, references included, and may be indented: four spaces do not make code here.",
  "A block tag may stand inside a list item — a <Diff> under a numbered step — when it is indented to the item's text: three spaces under `1. `, two under `- `, on the line after the item's text or after a blank line. Written at the left margin it ends the list instead, and the next item starts a new one.",
  "A location attribute (at=, left=, right=) is spelt as a reference is — path:12-30, or path:12-30@deletions for the old side. A <Diff>'s must sit inside one hunk of a file in the diff, the rule a comment anchor follows; a <Code>'s names lines of any file as it stands at the review's head, inside the file's length; a <Compare> side may be either — inside one hunk, on either side, or lines at the head (which has no @deletions side).",
  "A <Chapter label='…'> names a layer by its label, exactly as written in layers[].label, and exactly one layer may carry that label.",
  "A <Finding at='…'> names one of the review's comments by its anchor, exactly: the file as the comment writes it, the side (@deletions for an old-side comment), and the comment's own first and last line — copy them from the comment. A line inside a comment's range is not its anchor; rvw refuses it and names the anchor to write. Exactly one comment may carry it.",
  "focus='18-19' on a <Diff> or <Code> draws those lines emphasised. It is lines only, in at's numbering, and must lie inside at.",
  "A reference [label](path:12-30) may name a file the diff does not carry: it is read at the review's head, the file must be there and the lines inside it, with no @deletions (an unchanged file has one side), and the app opens those lines over the prose. Link unchanged code this way instead of putting its path in backticks.",
  "Code is a fenced block, never a tag's content. In this prose `<` opens a tag, so a literal one goes in backticks or is written \\<, and a link is [text](url), never <url>.",
  "A fence that names a language (```ts, ```py) is highlighted as the diff is; a ```mermaid or ```reladraw fence is drawn as a diagram (see Diagrams).",
  "rvw emit and rvw check refuse a tag the app cannot draw, with its line and column inside the field's string.",
  "rvw emit --body <file> reads overview.body from a markdown file rather than a JSON string, so nothing in it is escaped; a problem in it is then located by the file's own line and column. rvw check --body <file> checks an artifact as if its body were that file.",
];

/** The slice of JSON Schema an attribute row is read from. Parsed rather than cast: it is
 * zod's output, and a shape it stops producing should fail here, loudly, in a test. */
const AttributesJsonSchema = z.object({
  properties: z
    .record(
      z.string(),
      z.object({
        description: z.string().optional(),
        enum: z.array(z.union([z.string(), z.number(), z.boolean()])).optional(),
        default: z.union([z.string(), z.number(), z.boolean()]).optional(),
      }),
    )
    .default({}),
  required: z.array(z.string()).default([]),
});

/** A tag's attributes as rows, from its schema's *input* side — the strings an author writes,
 * before a location becomes a path and a span. */
function attributeDocs(name: TagName): AttributeDoc[] {
  const schema = AttributesJsonSchema.parse(
    z.toJSONSchema(DOCUMENT_TAGS[name].attributes, { io: "input" }),
  );
  return Object.entries(schema.properties).map(([attribute, property]) => ({
    name: attribute,
    required: schema.required.includes(attribute),
    values: property.enum?.map(String) ?? null,
    default: property.default === undefined ? null : String(property.default),
    description: property.description ?? null,
  }));
}

export function componentCatalog(): ComponentCatalogDoc {
  return {
    fields: DOCUMENT_FIELDS,
    rules: RULES,
    components: TAG_NAMES.map((name) => {
      const spec = DOCUMENT_TAGS[name];
      return {
        name,
        placement: spec.placement,
        children: spec.children,
        description: spec.description,
        attributes: attributeDocs(name),
        example: spec.example,
      };
    }),
    fences: DIAGRAM_LANGUAGES.map((language) => ({
      language,
      description: DIAGRAM_FENCES[language].description,
      checked: DIAGRAM_FENCES[language].gated,
      example: DIAGRAM_FENCES[language].example,
    })),
    reladraw: { version: RELADRAW_GUIDE_VERSION, sections: RELADRAW_GUIDE },
  };
}

/** What a tag holds, in the words the text form uses. */
function holds(children: TagChildren): string {
  switch (children) {
    case "markdown":
      return "holds markdown";
    case "none":
      return "self-closing";
  }
}

function attributeLine(attribute: AttributeDoc): string {
  const values = attribute.values === null ? "string" : attribute.values.join(" | ");
  const presence = attribute.required
    ? "required"
    : attribute.default === null
      ? "optional"
      : `optional, default ${attribute.default}`;
  return `    ${attribute.name}  ${values}  (${presence})`;
}

/** The catalog as text, one line per array element: a heading, each tag, the diagrams, the
 * reladraw cheat sheet, then the rules. */
export function componentCatalogText(catalog: ComponentCatalogDoc = componentCatalog()): string[] {
  const lines = [`Components — tags the app draws in ${catalog.fields.join(" and ")}`, ""];
  for (const component of catalog.components) {
    lines.push(...componentLines(component), "");
  }
  lines.push("Diagrams — fenced blocks drawn as pictures, in the same fields");
  for (const fence of catalog.fences) {
    lines.push(...fenceLines(fence), "");
  }
  lines.push(...reladrawLines(catalog.reladraw), "", "Rules");
  for (const rule of catalog.rules) {
    lines.push(`  - ${rule}`);
  }
  return lines;
}

/** The entries `rvw components <name>…` asks for: a tag by its name, a diagram fence by its
 * language, each matched without regard to case (`diff` is `<Diff>`), in the order asked.
 * `unknown` lists the names that matched nothing, for the verb to refuse with the valid ones. */
export type CatalogSelection = {
  components: ComponentDoc[];
  fences: FenceDoc[];
  unknown: string[];
};

export function selectCatalogEntries(
  names: readonly string[],
  catalog: ComponentCatalogDoc = componentCatalog(),
): CatalogSelection {
  const selection: CatalogSelection = { components: [], fences: [], unknown: [] };
  for (const name of names) {
    const wanted = name.replaceAll(/^<|\/?>$/gu, "").toLowerCase();
    const component = catalog.components.find((each) => each.name.toLowerCase() === wanted);
    const fence = catalog.fences.find((each) => each.language === wanted);
    if (component === undefined && fence === undefined) {
      selection.unknown.push(name);
    } else if (component !== undefined && !selection.components.includes(component)) {
      selection.components.push(component);
    } else if (fence !== undefined && !selection.fences.includes(fence)) {
      selection.fences.push(fence);
    }
  }
  return selection;
}

/** Every name `selectCatalogEntries` takes, tags first: what a refusal lists. */
export function catalogEntryNames(catalog: ComponentCatalogDoc = componentCatalog()): string[] {
  return [
    ...catalog.components.map((component) => component.name),
    ...catalog.fences.map((fence) => fence.language),
  ];
}

/** The chosen entries as text: each tag and fence as the whole catalog prints it — the reladraw
 * cheat sheet with the reladraw fence, since that is what writing one needs — then one line
 * saying where the rules every tag follows are. */
export function catalogSelectionText(
  selection: CatalogSelection,
  catalog: ComponentCatalogDoc = componentCatalog(),
): string[] {
  const lines: string[] = [];
  for (const component of selection.components) {
    lines.push(...componentLines(component), "");
  }
  for (const fence of selection.fences) {
    lines.push(...fenceLines(fence), "");
    if (fence.language === "reladraw") {
      lines.push(...reladrawLines(catalog.reladraw), "");
    }
  }
  lines.push("The rules every tag follows: rvw components, with no names.");
  return lines;
}

function componentLines(component: ComponentDoc): string[] {
  const lines = [
    `<${component.name}>  ${component.placement} · ${holds(component.children)}`,
    `  ${component.description}`,
  ];
  if (component.attributes.length > 0) {
    lines.push("  attributes:");
    for (const attribute of component.attributes) {
      lines.push(attributeLine(attribute));
      if (attribute.description !== null) {
        lines.push(`      ${attribute.description}`);
      }
    }
  }
  lines.push("  example:");
  for (const line of component.example.split("\n")) {
    lines.push(`    ${line}`);
  }
  return lines;
}

function fenceLines(fence: FenceDoc): string[] {
  const lines = [
    `\`\`\`${fence.language}  ${fence.checked ? "checked by rvw" : "not checked by rvw"}`,
    `  ${fence.description}`,
    "  example:",
  ];
  for (const line of fence.example.split("\n")) {
    lines.push(`    ${line}`);
  }
  return lines;
}

function reladrawLines(reladraw: ComponentCatalogDoc["reladraw"]): string[] {
  const lines = [
    `reladraw on one screen (reladraw ${reladraw.version}; every example draws with no finding)`,
  ];
  for (const section of reladraw.sections) {
    lines.push(`  ${section.title}`);
    for (const note of section.notes) {
      lines.push(`    - ${note}`);
    }
    if (section.example !== null) {
      for (const line of section.example.split("\n")) {
        lines.push(`      ${line}`);
      }
    }
  }
  return lines;
}
