import { describe, expect, it } from "vitest";
import type { Root } from "mdast";
import {
  documentTags,
  nestedLinks,
  parseDocument,
  placeTags,
  rawTagOf,
  type TagElement,
} from "./document";
import { readTag } from "./document-components";
import { treeReferences } from "./markdown";

// The document tier's grammar: what the tag syntax adds to CommonMark + GFM, what it takes
// away (indented code, HTML, `<url>` autolinks — as MDX does), where a tag ends up standing,
// and how a parse that fails is located. The tokenizer is upstream's and not re-tested; what
// is tested is the configuration this app chose and the reading it puts on the result.

function tree(text: string): Root {
  const parsed = parseDocument(text);
  if (!parsed.ok) {
    throw new Error(`expected a parse: ${parsed.failure.message}`);
  }
  return parsed.tree;
}

function onlyTag(text: string): TagElement {
  const tags = documentTags(tree(text));
  expect(tags).toHaveLength(1);
  const [tag] = tags;
  if (tag === undefined) {
    throw new Error("no tag");
  }
  return tag;
}

describe("parseDocument", () => {
  it("reads plain markdown exactly as the comment tier does", () => {
    const parsed = tree("Some **bold** prose with [a link](src/a.ts:3).\n\n- a\n- b");
    expect(parsed.children.map((node) => node.type)).toEqual(["paragraph", "list"]);
  });

  it("reads a multi-line tag as a flow element holding markdown", () => {
    const tag = onlyTag('<Callout tone="risk">\nA **b** [x](src/a.ts:1)\n</Callout>');
    expect(tag.type).toBe("mdxJsxFlowElement");
    expect(tag.name).toBe("Callout");
    expect(tag.children.map((child) => child.type)).toEqual(["paragraph"]);
  });

  it("unravels a one-line block tag out of the paragraph the parser put it in", () => {
    const parsed = tree('Before.\n\n<Callout tone="note">short</Callout>\n\nAfter.');
    expect(parsed.children.map((node) => node.type)).toEqual([
      "paragraph",
      "mdxJsxFlowElement",
      "paragraph",
    ]);
    const tag = onlyTag('<Callout tone="note">short *aside*</Callout>');
    expect(tag.type).toBe("mdxJsxFlowElement");
    expect(tag.children.map((child) => child.type)).toEqual(["paragraph"]);
    expect(readTag(rawTagOf(tag))).toEqual({
      ok: true,
      tag: { name: "Callout", attributes: { tone: "note" } },
    });
  });

  it("leaves a block tag mid-sentence inline, where readTag refuses its placement", () => {
    const tag = onlyTag("Text <Callout>x</Callout> more text.");
    expect(tag.type).toBe("mdxJsxTextElement");
    expect(readTag(rawTagOf(tag))).toMatchObject({
      ok: false,
      issue: { kind: "placement", expected: "block" },
    });
  });

  it("does not read four indented spaces inside a tag as a code block", () => {
    const tag = onlyTag("<Callout>\n\n    four spaces in\n\n</Callout>");
    expect(tag.children.map((child) => child.type)).toEqual(["paragraph"]);
  });

  it("keeps fences — the one way to write code — verbatim, angle brackets and all", () => {
    const parsed = tree("```mermaid\ngraph LR\n  A <--> D\n```");
    expect(parsed.children[0]).toMatchObject({ type: "code", lang: "mermaid" });
  });

  it("leaves a `<` with a space after it, and braces in prose, as text", () => {
    expect(documentTags(tree("a < b, and {not an expression}"))).toEqual([]);
  });

  it("finds references inside a tag's children", () => {
    const { references } = treeReferences(
      tree('<Callout tone="risk">\nSee [the resume path](src/client.ts:40-52).\n</Callout>'),
    );
    expect(references).toEqual([
      expect.objectContaining({
        path: "src/client.ts",
        span: { side: "additions", startLine: 40, endLine: 52 },
      }),
    ]);
  });

  it("lifts a block tag on the line after a list item's text out of that item's paragraph", () => {
    // CommonMark reads the tag's line as the paragraph's continuation; its author meant a
    // figure under the item, which is what the placement pass makes it.
    const parsed = tree("1. Events carry a number\n   <Callout>why</Callout>\n2. Next");
    const [list] = parsed.children;
    expect(list?.type).toBe("list");
    const item = list?.type === "list" ? list.children[0] : undefined;
    expect(item?.children.map((child) => child.type)).toEqual(["paragraph", "mdxJsxFlowElement"]);
    expect(item?.children[0]).toMatchObject({
      children: [{ type: "text", value: "Events carry a number" }],
    });
  });

  // A figure under a numbered step is how a walkthrough reads; where its indentation puts it is
  // the whole of whether it belongs to the step or ends the list.
  describe("a block tag in a list item", () => {
    function itemChildren(text: string, item = 0): string[] {
      const [list] = tree(text).children;
      const node = list?.type === "list" ? list.children[item] : undefined;
      return node?.children.map((child) => child.type) ?? [];
    }

    it("belongs to the item when indented to its text, after a blank line", () => {
      expect(itemChildren("1. Step\n\n   <Diff at='a.ts:1-2' />\n\n2. Next")).toEqual([
        "paragraph",
        "mdxJsxFlowElement",
      ]);
      expect(itemChildren("- Step\n\n  <Diff at='a.ts:1-2' />\n\n- Next")).toEqual([
        "paragraph",
        "mdxJsxFlowElement",
      ]);
    });

    it("belongs to a nested list's item when indented to that item's text", () => {
      const [list] = tree("1. Step\n   - sub\n\n     <Diff at='a.ts:1-2' />\n2. Next").children;
      const nested = list?.type === "list" ? list.children[0]?.children[1] : undefined;
      expect(nested?.type).toBe("list");
      const item = nested?.type === "list" ? nested.children[0] : undefined;
      expect(item?.children.map((child) => child.type)).toEqual(["paragraph", "mdxJsxFlowElement"]);
    });

    it("holds markdown in a block tag that spans lines inside an item", () => {
      const tag = onlyTag(
        "1. Step\n\n   <Callout tone='risk'>\n   Inner **text**\n   </Callout>\n",
      );
      expect(tag.type).toBe("mdxJsxFlowElement");
      expect(readTag(rawTagOf(tag)).ok).toBe(true);
    });

    it("ends the list when written at the left margin, the next item starting a new one", () => {
      const parsed = tree("1. Step\n<Diff at='a.ts:1-2' />\n2. Next");
      expect(parsed.children.map((node) => node.type)).toEqual([
        "list",
        "mdxJsxFlowElement",
        "list",
      ]);
      // Numbered on: the second list starts at 2, so the reader still sees step 2.
      expect(parsed.children[2]).toMatchObject({ type: "list", start: 2 });
    });

    it("reads as a block wherever it stands in the item, so the catalog accepts it", () => {
      for (const text of [
        "1. Step\n   <Diff at='a.ts:1-2' />",
        "1. Step\n\n   <Diff at='a.ts:1-2' />",
        "1. Step\n\n    <Diff at='a.ts:1-2' />",
      ]) {
        expect(readTag(rawTagOf(onlyTag(text))).ok).toBe(true);
      }
    });
  });

  it("splits a paragraph around a block tag on lines of its own, keeping the prose either side", () => {
    const parsed = tree("Before it,\n<Callout tone='risk'>\nthe aside\n</Callout>\nand after it.");
    expect(parsed.children.map((node) => node.type)).toEqual([
      "paragraph",
      "mdxJsxFlowElement",
      "paragraph",
    ]);
    expect(parsed.children[0]).toMatchObject({ children: [{ value: "Before it," }] });
    expect(parsed.children[2]).toMatchObject({ children: [{ value: "and after it." }] });
  });

  it("lifts a one-line block tag the same way when the field uses CRLF line endings", () => {
    const parsed = tree("Text\r\n<Callout>x</Callout>\r\nmore");
    expect(parsed.children.map((node) => node.type)).toEqual([
      "paragraph",
      "mdxJsxFlowElement",
      "paragraph",
    ]);
    expect(parsed.children[0]).toMatchObject({ children: [{ value: "Text" }] });
    expect(parsed.children[2]).toMatchObject({ children: [{ value: "more" }] });
    expect(readTag(rawTagOf(onlyTag("Text\r\n<Callout>x</Callout>\r\nmore"))).ok).toBe(true);
  });

  it("does not lift a block tag that shares a line with words", () => {
    const parsed = tree("Before it <Callout>x</Callout>\nafter.");
    expect(parsed.children.map((node) => node.type)).toEqual(["paragraph"]);
  });
});

describe("parseDocument failures", () => {
  it("locates an unclosed tag at its opening, not at the paragraph it failed to close in", () => {
    const parsed = parseDocument("First line.\n\nSee Array<string> here.");
    expect(parsed).toEqual({
      ok: false,
      failure: expect.objectContaining({ line: 3, column: 10 }),
    });
  });

  it("locates an unclosed tag at the end of the text, where the library gives no place", () => {
    const parsed = parseDocument("Prose.\n\n<br>");
    expect(parsed).toEqual({ ok: false, failure: expect.objectContaining({ line: 3, column: 1 }) });
  });

  it("refuses HTML comments and <url> autolinks, without MDX's advice to use expressions", () => {
    const comment = parseDocument("a <!-- note --> b");
    expect(comment).toEqual({
      ok: false,
      failure: expect.objectContaining({ line: 1, column: 4 }),
    });
    expect(comment.ok ? "" : comment.failure.message).not.toContain("note:");
    expect(parseDocument("see <https://example.com>").ok).toBe(false);
  });

  it("locates a mismatched closing tag at the closing tag", () => {
    const parsed = parseDocument("<Callout>\nx\n</Callou>");
    expect(parsed).toEqual({ ok: false, failure: expect.objectContaining({ line: 3 }) });
  });
});

describe("rawTagOf", () => {
  it("reads the four attribute shapes JSX can spell", () => {
    const tag = onlyTag("<Callout a=\"x\" b='y' c d={e} {...f}>z</Callout>");
    expect(rawTagOf(tag).attributes).toEqual([
      { kind: "literal", name: "a", value: "x" },
      { kind: "literal", name: "b", value: "y" },
      { kind: "valueless", name: "c" },
      { kind: "expression", name: "d" },
      { kind: "spread" },
    ]);
  });

  it("reads a self-closing tag as holding nothing", () => {
    expect(rawTagOf(onlyTag('<Callout tone="note" />')).hasChildren).toBe(false);
    expect(rawTagOf(onlyTag("<Callout>x</Callout>")).hasChildren).toBe(true);
  });
});

describe("placeTags", () => {
  it("folds an inline tag that was written alone on its lines back into a paragraph", () => {
    // No inline tag is in the catalog yet, so the pass is driven with a placement of its own.
    const parsed = parseDocument("<Chip>\nword\n</Chip>");
    if (!parsed.ok) {
      throw new Error("expected a parse");
    }
    expect(parsed.tree.children[0]?.type).toBe("mdxJsxFlowElement");
    placeTags(parsed.tree, (name) => (name === "Chip" ? "inline" : null));
    expect(parsed.tree.children[0]).toMatchObject({
      type: "paragraph",
      children: [{ type: "mdxJsxTextElement", name: "Chip", children: [{ type: "text" }] }],
    });
  });

  it("never moves a name the catalog does not know", () => {
    const tag = onlyTag("<Future>x</Future>");
    expect(tag.type).toBe("mdxJsxTextElement");
  });
});

describe("nestedLinks", () => {
  // react-markdown resolves `[words][ref]` through its definition to the same `<a>` as
  // `[words](…)`, so a reference-style link nests exactly as an inline one does.
  it("counts a reference-style link as a link, in both directions", () => {
    const definition = "\n\n[docs]: https://example.com";
    expect(nestedLinks(tree(`[see <Chapter label='A' />][docs].${definition}`))).toEqual([
      { inner: "Chapter", outer: "link", line: 1, column: 6 },
    ]);
    expect(
      nestedLinks(tree(`<Chapter label='A'>see [the docs][docs]</Chapter>.${definition}`)),
    ).toEqual([{ inner: "link", outer: "Chapter", line: 1, column: 24 }]);
    expect(nestedLinks(tree(`<Chapter label='A'>see [docs]</Chapter>.${definition}`))).toEqual([
      { inner: "link", outer: "Chapter", line: 1, column: 24 },
    ]);
  });

  it("leaves brackets with no definition alone — the parser never made them a link", () => {
    expect(nestedLinks(tree("<Chapter label='A'>see [docs]</Chapter>."))).toEqual([]);
  });
});

describe("attribute quoting", () => {
  // What `rvw components` tells an author about quotes is held here against the real parser,
  // because the gate and the renderer both read attribute values off this tree (`rawTagOf`):
  // a value decoded here is decoded identically in both, and there is no second decoder to
  // drift. mdast-util-mdx-jsx decodes character references in a literal value; JSX has no
  // backslash escape, so `\'` would end the value.
  function titleOf(text: string): string | undefined {
    const reading = readTag(rawTagOf(onlyTag(text)));
    if (!reading.ok || reading.tag.name !== "Diff") {
      throw new Error("expected a <Diff>");
    }
    return reading.tag.attributes.title;
  }

  it("takes double-quoted values as well as single-quoted ones", () => {
    expect(titleOf(`<Diff at="src/a.ts:1-2" title="it's fine" />`)).toBe("it's fine");
    expect(titleOf(`<Diff at='src/a.ts:1-2' title='say "hi"' />`)).toBe('say "hi"');
  });

  it("decodes &apos;, &#39; and &quot; inside a value, so either quote can hold either", () => {
    expect(titleOf("<Diff at='src/a.ts:1-2' title='the parser&apos;s fallback' />")).toBe(
      "the parser's fallback",
    );
    expect(titleOf("<Diff at='src/a.ts:1-2' title='the parser&#39;s fallback' />")).toBe(
      "the parser's fallback",
    );
    expect(titleOf(`<Diff at="src/a.ts:1-2" title="say &quot;hi&quot;" />`)).toBe('say "hi"');
    // `&amp;` is a reference too; a bare `&` that starts none is kept as written.
    expect(titleOf("<Diff at='src/a.ts:1-2' title='a &amp; b & c' />")).toBe("a & b & c");
  });

  it("ends a single-quoted value at an apostrophe — there is no backslash escape", () => {
    const parsed = parseDocument("<Diff at='src/a.ts:1-2' title='it\\'s' />");
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    // The shape the gate's quote hint (`syntaxHint` in tools/review-validator.ts) matches on.
    expect(parsed.failure.message).toMatch(
      /^Unexpected character `'` \(U\+0027\) in attribute name/u,
    );
  });

  it("matches a <Chapter> label written with a reference against the label as decoded", () => {
    const reading = readTag(
      rawTagOf(onlyTag("See <Chapter label='The parser&apos;s fallback'>it</Chapter>.")),
    );
    expect(reading.ok && reading.tag.name === "Chapter" ? reading.tag.attributes.label : null).toBe(
      "The parser's fallback",
    );
  });
});
