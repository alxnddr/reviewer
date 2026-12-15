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

type AttributeDoc = {
  name: string;
  required: boolean;
  values: string[] | null;
  default: string | null;
  description: string | null;
};

type ComponentDoc = {
  name: TagName;
  placement: TagPlacement;
  children: TagChildren;
  description: string;
  attributes: AttributeDoc[];
  example: string;
};

type FenceDoc = {
  language: DiagramLanguage;
  description: string;
  checked: boolean;
  example: string;
};

type ComponentCatalogDoc = {
  fields: string[];
  rules: string[];
  components: ComponentDoc[];
  fences: FenceDoc[];
  reladraw: { version: string; sections: readonly GuideSection[] };
};

const DOCUMENT_FIELDS = ["overview.body", "layers[].description"];

const RULES = [
  "Tags are read in overview.body and in a layer's description, nowhere else: a comment's body, evidence and postable stay plain markdown.",
  "A tag's name is PascalCase and from this list. HTML (<br>, <kbd>, <details>) is refused — write markdown instead.",
  "Attribute values are quoted strings: no {expressions}, no {...spreads}, no class or style. Either quote works: <Callout tone='risk'> or <Callout tone=\"risk\">.",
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
];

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

function holds(children: TagChildren): string {
  switch (children) {
    case "markdown":
      return "holds markdown";
    case "none":
      return "self-closing";
  }
}

function presence(attribute: AttributeDoc): string {
  if (attribute.required) {
    return "required";
  }
  return attribute.default === null ? "optional" : `optional, default ${attribute.default}`;
}

function attributeLine(attribute: AttributeDoc): string {
  const values = attribute.values === null ? "string" : attribute.values.join(" | ");
  return `    ${attribute.name}  ${values}  (${presence(attribute)})`;
}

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

type CatalogSelection = {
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

export function catalogEntryNames(catalog: ComponentCatalogDoc = componentCatalog()): string[] {
  return [
    ...catalog.components.map((component) => component.name),
    ...catalog.fences.map((fence) => fence.language),
  ];
}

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
