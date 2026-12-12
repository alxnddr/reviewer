import { describe, expect, it } from "vitest";
import type { Element, Root as HastRoot, RootContent as HastContent } from "hast";
import type { Root } from "mdast";
import { toHast } from "mdast-util-to-hast";
import { documentTags, parseDocument } from "../../../shared/document";
import { TAG_MARK, readTagMark, remarkTagMarks, tagFallback } from "./document-tags";

// The renderer's half of a component tag, short of React: how a tag is marked in the tree, and
// how the mark is read back. No DOM here, so the components themselves are not rendered; what
// they are handed is.

function marked(text: string): Root {
  const parsed = parseDocument(text);
  if (!parsed.ok) {
    throw new Error("expected a parse");
  }
  remarkTagMarks()(parsed.tree);
  return parsed.tree;
}

function markOf(text: string): unknown {
  const [tag] = documentTags(marked(text));
  return tag?.data?.hProperties?.[TAG_MARK];
}

describe("remarkTagMarks", () => {
  it("turns a block tag into a div and an inline one into a span — never the tag's own name", () => {
    const [block] = documentTags(marked("<Callout>\nx\n</Callout>"));
    expect(block?.data?.hName).toBe("div");
    const [inline] = documentTags(marked("Some <script>alert(1)</script> text."));
    expect(inline?.data?.hName).toBe("span");
  });

  it("carries the tag as the parser saw it, and nothing else, as the one property", () => {
    const [tag] = documentTags(marked("<Callout tone='risk' style='x'>\ny\n</Callout>"));
    expect(Object.keys(tag?.data?.hProperties ?? {})).toEqual([TAG_MARK]);
  });
});

// The one step between a mark and its component that nothing above sees: `mdast-util-to-hast`
// (the copy `remark-rehype` runs inside react-markdown) honouring `data.hName`/`hProperties` on a
// node type it does not know, and keeping the property under the name `Markdown`'s `div`/`span`
// renderers read off `node.properties`. If an upgrade changed either — unknown-node handling or
// property naming — every tag would silently draw as a bare, unmarked div or span, no chip and no
// failing test anywhere else. No React is rendered: the hast is what react-markdown hands over.
describe("a mark through mdast-util-to-hast", () => {
  function markedElements(node: HastRoot | HastContent): Element[] {
    const own = node.type === "element" && TAG_MARK in node.properties ? [node] : [];
    const children =
      "children" in node ? node.children.flatMap((child) => markedElements(child)) : [];
    return [...own, ...children];
  }

  it("becomes a div for a block tag and a span for an inline one, carrying the mark by name", () => {
    const hast = toHast(
      marked("<Callout tone='risk'>\nSee <Chapter label='Wire' /> first.\n</Callout>"),
    );
    const elements = markedElements(hast);
    expect(elements.map((element) => element.tagName)).toEqual(["div", "span"]);
    expect(elements.map((element) => readTagMark(element.properties[TAG_MARK]))).toEqual([
      { ok: true, tag: { name: "Callout", attributes: { tone: "risk" } } },
      { ok: true, tag: { name: "Chapter", attributes: { label: "Wire" } } },
    ]);
  });

  it("draws a block tag indented under a list item as a div inside that item", () => {
    const hast = toHast(marked("1. A step\n\n   <Diff at='a.ts:1-2' />\n\n2. Next"));
    const items: Element[] = [];
    const collect = (node: HastRoot | HastContent): void => {
      if (node.type === "element" && node.tagName === "li") {
        items.push(node);
      }
      if ("children" in node) {
        node.children.forEach(collect);
      }
    };
    collect(hast);
    expect(items).toHaveLength(2);
    const [first] = items;
    expect(
      first === undefined ? [] : markedElements(first).map((element) => element.tagName),
    ).toEqual(["div"]);
  });

  it("keeps the tag's children as the element's, so the component draws the author's words", () => {
    const [callout] = markedElements(toHast(marked("<Callout>\n**bold** words\n</Callout>")));
    expect(JSON.stringify(callout?.children)).toContain('"tagName":"strong"');
  });
});

describe("readTagMark", () => {
  it("reads a marked catalog tag back through the catalog", () => {
    expect(readTagMark(markOf("<Callout tone='decision'>\nx\n</Callout>"))).toEqual({
      ok: true,
      tag: { name: "Callout", attributes: { tone: "decision" } },
    });
  });

  it("re-validates rather than trusting the mark: a bad tag reads as the catalog's refusal", () => {
    expect(readTagMark(markOf("<Callout tone={x}>\ny\n</Callout>"))).toMatchObject({
      ok: false,
      issue: { kind: "expressionAttribute" },
    });
  });

  it("answers null — not a tag — for anything that is not a mark, and never throws", () => {
    for (const value of [undefined, 3, "", "{", '{"name":1}', "null"]) {
      expect(readTagMark(value)).toBeNull();
    }
  });
});

describe("tagFallback", () => {
  it("tells a reader an unknown PascalCase tag needs a newer build, and anything else could not be drawn", () => {
    expect(tagFallback({ kind: "unknownTag" })).toBe("newer");
    expect(tagFallback({ kind: "htmlTag" })).toBe("undrawable");
    expect(tagFallback({ kind: "badAttributes", issues: [] })).toBe("undrawable");
  });
});
