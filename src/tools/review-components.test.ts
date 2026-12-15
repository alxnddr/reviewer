import { describe, expect, it } from "vitest";
import { DOCUMENT_TAGS, TAG_NAMES, readTag } from "../shared/document-components";
import { documentTags, parseDocument, rawTagOf } from "../shared/document";
import { DIAGRAM_FENCES, DIAGRAM_LANGUAGES } from "../shared/diagrams";
import { componentCatalog, componentCatalogText } from "./review-components";

describe("componentCatalog", () => {
  it("lists every catalog tag, in catalog order, with its row's own facts", () => {
    const catalog = componentCatalog();
    expect(catalog.components.map((component) => component.name)).toEqual(TAG_NAMES);
    for (const component of catalog.components) {
      const spec = DOCUMENT_TAGS[component.name];
      expect(component).toMatchObject({
        placement: spec.placement,
        children: spec.children,
        description: spec.description,
        example: spec.example,
      });
    }
  });

  it("reads attribute rows off the tag's schema — values, default and description", () => {
    const [callout] = componentCatalog().components;
    expect(callout?.attributes).toEqual([
      {
        name: "tone",
        required: false,
        values: ["note", "risk", "decision", "question"],
        default: "note",
        description: expect.stringContaining("What kind of aside") as unknown,
      },
    ]);
  });
});

describe("componentCatalog on a location attribute", () => {
  it("states a <Diff>'s at= as the required string an author writes, not what it parses to", () => {
    const diff = componentCatalog().components.find((component) => component.name === "Diff");
    expect(diff?.attributes).toEqual([
      {
        name: "at",
        required: true,
        values: null,
        default: null,
        description: expect.stringContaining("inside one hunk") as unknown,
      },
      {
        name: "title",
        required: false,
        values: null,
        default: null,
        description: expect.stringContaining("caption") as unknown,
      },
      {
        name: "focus",
        required: false,
        values: null,
        default: null,
        description: expect.stringContaining("inside its range") as unknown,
      },
    ]);
  });
});

describe("componentCatalog on a location read at the head", () => {
  it("states a <Code>'s at= as any file at the head, with no old side", () => {
    const code = componentCatalog().components.find((component) => component.name === "Code");
    expect(code).toMatchObject({ placement: "block", children: "none" });
    expect(code?.attributes.map((attribute) => attribute.name)).toEqual(["at", "title", "focus"]);
    expect(code?.attributes[0]?.description).toContain("review's head");
    expect(code?.attributes[0]?.description).toContain("No @deletions");
  });
});

describe("componentCatalogText", () => {
  it("prints each tag's heading, attributes and example, then the rules", () => {
    const text = componentCatalogText().join("\n");
    expect(text).toContain("<Callout>  block · holds markdown");
    expect(text).toContain("    <Callout tone='risk'>");
    expect(text.indexOf("Rules")).toBeGreaterThan(text.indexOf("<Callout>"));
  });
});

describe("componentCatalog on diagram fences", () => {
  it("lists every diagram language beside the tags, with whether rvw checks it", () => {
    expect(componentCatalog().fences).toEqual(
      DIAGRAM_LANGUAGES.map((language) => ({
        language,
        description: DIAGRAM_FENCES[language].description,
        checked: DIAGRAM_FENCES[language].gated,
        example: DIAGRAM_FENCES[language].example,
      })),
    );
  });

  it("prints them under their own heading, before the rules", () => {
    const text = componentCatalogText().join("\n");
    expect(text).toContain("```reladraw  checked by rvw");
    expect(text).toContain("```mermaid  checked by rvw");
    expect(text.indexOf("Diagrams")).toBeGreaterThan(text.indexOf("<Callout>"));
    expect(text.indexOf("Rules")).toBeGreaterThan(text.indexOf("```reladraw  checked"));
  });
});

describe("componentCatalog on <Compare> and <Chapter>", () => {
  it("states a <Compare>'s two sides as required locations, and its rule", () => {
    const compare = componentCatalog().components.find((component) => component.name === "Compare");
    expect(compare).toMatchObject({ placement: "block", children: "none" });
    expect(compare?.attributes.map((attribute) => [attribute.name, attribute.required])).toEqual([
      ["left", true],
      ["right", true],
      ["mode", false],
      ["title", false],
    ]);
    expect(compare?.attributes.find((attribute) => attribute.name === "mode")).toMatchObject({
      values: ["diff", "side"],
      default: "diff",
    });
    expect(compare?.description).toContain("mode='side'");
    const rule = componentCatalog().rules.find((line) => line.includes("<Compare> side"));
    expect(rule).toContain("inside one hunk, on either side, or lines at the head");
  });

  it("states a <Chapter> as an inline link by exact layer label", () => {
    const chapter = componentCatalog().components.find((component) => component.name === "Chapter");
    expect(chapter).toMatchObject({ placement: "inline", children: "markdown" });
    expect(chapter?.attributes).toEqual([
      expect.objectContaining({ name: "label", required: true }),
    ]);
    expect(componentCatalogText().join("\n")).toContain("<Chapter>  inline · holds markdown");
  });

  it("states a <Finding> as a block naming a comment by its anchor, and the rule", () => {
    const finding = componentCatalog().components.find((component) => component.name === "Finding");
    expect(finding).toMatchObject({ placement: "block", children: "none" });
    expect(finding?.attributes).toEqual([expect.objectContaining({ name: "at", required: true })]);
    const rule = componentCatalog().rules.find((line) => line.startsWith("A <Finding"));
    expect(rule).toContain("the comment's own first and last line");
    expect(rule).not.toContain("overlap");
  });
});

describe("the quoting rule", () => {
  it("states how to put an apostrophe in a single-quoted value, and its example reads so", () => {
    const rule = componentCatalog().rules.find((line) => line.includes("&apos;")) ?? "";
    expect(rule).toContain("title='the parser&apos;s fallback'");
    expect(rule).toContain("There is no backslash escape");
    const parsed = parseDocument("<Diff at='src/a.ts:1' title='the parser&apos;s fallback' />");
    if (!parsed.ok) throw new Error("the documented example must parse");
    const [tag] = documentTags(parsed.tree);
    const reading = tag === undefined ? null : readTag(rawTagOf(tag));
    expect(
      reading?.ok === true && reading.tag.name === "Diff" ? reading.tag.attributes.title : null,
    ).toBe("the parser's fallback");
  });
});
