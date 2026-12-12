import { describe, expect, it } from "vitest";
import type { Root, RootContent } from "mdast";
import { parseMarkdown } from "../../../shared/markdown";
import { descriptionHtmlAsProse } from "./description-html";

// A pull request description's raw HTML, read as the prose it shows: what each kind of tag
// becomes, what is dropped with its content, and what is never touched because it is code.

/** A node as the test compares it: its type and content, without where it sat in the source. */
type Shape = {
  type: string;
  value?: string;
  url?: string;
  alt?: string | null;
  children?: Shape[];
};

function shape(node: RootContent | Root): Shape {
  const out: Shape = { type: node.type };
  if ("value" in node) {
    out.value = node.value;
  }
  if (node.type === "image") {
    out.url = node.url;
    out.alt = node.alt ?? null;
  }
  if ("children" in node) {
    out.children = node.children.map((child) => shape(child));
  }
  return out;
}

/** The description's blocks after the transform. */
function blocks(markdown: string): Shape[] {
  const tree = parseMarkdown(markdown);
  descriptionHtmlAsProse(tree);
  return shape(tree).children ?? [];
}

const text = (value: string): Shape => ({ type: "text", value });
const paragraph = (...children: Shape[]): Shape => ({ type: "paragraph", children });

describe("descriptionHtmlAsProse", () => {
  it("reads a pasted screenshot as an image with its alt text and address", () => {
    expect(
      blocks(
        'Before:\n\n<img width="800" alt="The old dialog" src="https://github.com/user-attachments/assets/abc" />',
      ),
    ).toEqual([
      paragraph(text("Before:")),
      paragraph({
        type: "image",
        url: "https://github.com/user-attachments/assets/abc",
        alt: "The old dialog",
      }),
    ]);
  });

  it("reads an image inside a sentence in place, with no alt as none", () => {
    expect(blocks('See <img src="https://example.com/a.png"> here.')).toEqual([
      paragraph(
        text("See "),
        { type: "image", url: "https://example.com/a.png", alt: null },
        text(" here."),
      ),
    ]);
  });

  it("drops details and summary and keeps the summary as a line of prose", () => {
    expect(
      blocks("<details>\n<summary>Logs &amp; traces</summary>\n\nIt failed twice.\n\n</details>"),
    ).toEqual([paragraph(text("Logs & traces")), paragraph(text("It failed twice."))]);
  });

  it("reads nested details as each summary in turn", () => {
    expect(
      blocks(
        "<details><summary>Outer</summary>\n<details><summary>Inner</summary>\n\nDeep.\n\n</details>\n</details>",
      ),
    ).toEqual([paragraph(text("Outer")), paragraph(text("Inner")), paragraph(text("Deep."))]);
  });

  it("keeps the text of a tag split across nodes, and makes a br a break", () => {
    expect(blocks("One <b>bold</b> word<br>and a second line.")).toEqual([
      paragraph(
        text("One "),
        text("bold"),
        text(" word"),
        { type: "break" },
        text("and a second line."),
      ),
    ]);
  });

  it("keeps the text after a tag that never closes", () => {
    expect(blocks("<div>\nStill read\n\nAnd this.")).toEqual([
      paragraph(text("Still read")),
      paragraph(text("And this.")),
    ]);
  });

  it("leaves a tag in a code span or a fence as written", () => {
    expect(
      blocks('Use `<img src="x">` like this:\n\n```html\n<details><summary>x</summary>\n```'),
    ).toEqual([
      paragraph(text("Use "), { type: "inlineCode", value: '<img src="x">' }, text(" like this:")),
      { type: "code", value: "<details><summary>x</summary>" },
    ]);
  });

  it("drops a script or a style with everything in it, as a block or inside a sentence", () => {
    expect(
      blocks("<script>\nalert(1)\n</script>\n\n<style>p { color: red }</style>\n\nKept."),
    ).toEqual([paragraph(text("Kept."))]);
    expect(blocks("Before <script>alert(1)</script> after.")).toEqual([
      paragraph(text("Before "), text(" after.")),
    ]);
    expect(blocks("Before <script>never closed.")).toEqual([paragraph(text("Before "))]);
  });

  it("drops comments, and leaves text that is not a tag as text", () => {
    expect(blocks("a <!-- hidden --> b, and 3 < 4 > 2")).toEqual([
      paragraph(text("a "), text(" b, and 3 < 4 > 2")),
    ]);
  });
});
