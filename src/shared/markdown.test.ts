import { describe, expect, it } from "vitest";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { toString } from "mdast-util-to-string";
import {
  findingClaim,
  flattenMarkdown,
  INLINE_MARKDOWN_PLUGINS,
  isExternalUrl,
  parseMarkdown,
  placedReferences,
  placeSpelling,
  proseReferences,
  rangeItemSpelling,
  readLinkTarget,
  readPlace,
  readRangeItem,
  remarkFileReferences,
} from "./markdown";

// remark owns the grammar and is tested upstream — nothing here re-checks what a `-`
// or a fence means. What is tested is the reading this app puts on top of it: which
// links are file references, where inside a file one points, which code spans become
// them, and how a body flattens for a surface too narrow to render it.

describe("INLINE_MARKDOWN_PLUGINS", () => {
  const inline = unified().use(remarkParse).use(INLINE_MARKDOWN_PLUGINS);
  const blocks = (text: string): string[] => inline.parse(text).children.map((block) => block.type);
  const words = (text: string): string => toString(inline.parse(text));

  it("reads a line that would open a block as the paragraph of the characters typed", () => {
    for (const line of [
      "# Not a heading",
      "- not a list",
      "1. not a list",
      "> not a quote",
      "```ts not a fence",
      "    not indented code",
      "---",
      "| a | b |",
      "[ref]: https://example.com",
      "[^1]: not a footnote",
      "<div>not html</div>",
    ]) {
      expect(blocks(line)).toEqual(["paragraph"]);
    }
    expect(words("# Not a heading")).toBe("# Not a heading");
    expect(words("- not a list")).toBe("- not a list");
    expect(words("```ts not a fence")).toBe("```ts not a fence");
  });

  it("still reads code spans and emphasis, which is all the keys promise", () => {
    const [paragraph] = inline.parse("Retries `upload()` *twice*, **then** stops.").children;
    expect(paragraph?.type === "paragraph" && paragraph.children.map((node) => node.type)).toEqual([
      "text",
      "inlineCode",
      "text",
      "emphasis",
      "text",
      "strong",
      "text",
    ]);
  });
});

describe("isExternalUrl", () => {
  it("reads a scheme (or a protocol-relative host) as leaving the app", () => {
    expect(isExternalUrl("https://example.com")).toBe(true);
    expect(isExternalUrl("mailto:a@b.co")).toBe(true);
    expect(isExternalUrl("//example.com")).toBe(true);
  });

  it("reads a path — including a Windows-ish or dotted one — as a file reference", () => {
    expect(isExternalUrl("src/a.ts")).toBe(false);
    expect(isExternalUrl("./src/a.ts")).toBe(false);
    expect(isExternalUrl("src/a.test.ts")).toBe(false);
  });
});

describe("readLinkTarget", () => {
  it("reads a bare path as the whole file", () => {
    expect(readLinkTarget("src/a.ts")).toEqual({
      kind: "reference",
      path: "src/a.ts",
      span: null,
    });
  });

  it("reads a line, a range, and a side", () => {
    expect(readLinkTarget("src/a.ts:12")).toEqual({
      kind: "reference",
      path: "src/a.ts",
      span: { side: "additions", startLine: 12, endLine: 12 },
    });
    expect(readLinkTarget("src/a.ts:12-20")).toEqual({
      kind: "reference",
      path: "src/a.ts",
      span: { side: "additions", startLine: 12, endLine: 20 },
    });
    expect(readLinkTarget("src/a.ts:12-20@deletions")).toEqual({
      kind: "reference",
      path: "src/a.ts",
      span: { side: "deletions", startLine: 12, endLine: 20 },
    });
  });

  // The order the span parse and the scheme test run in, from the outside: `index.ts` is a
  // legal scheme name, so a reference to a top-level file is the case a web-first reading
  // gets wrong — and gets wrong silently, as a link with no href.
  it("reads a line reference to a top-level file, whose path looks like a scheme", () => {
    expect(readLinkTarget("index.ts:12")).toEqual({
      kind: "reference",
      path: "index.ts",
      span: { side: "additions", startLine: 12, endLine: 12 },
    });
  });

  it("leaves the web the web, suffix-shaped or not", () => {
    expect(readLinkTarget("https://example.com")).toEqual({ kind: "external" });
    expect(readLinkTarget("mailto:a@b.co")).toEqual({ kind: "external" });
    expect(readLinkTarget("//example.com")).toEqual({ kind: "external" });
    expect(readLinkTarget("http://host/page:12")).toEqual({ kind: "external" });
  });

  it("calls a schemeless target with a suffix that is not a span malformed", () => {
    expect(readLinkTarget("src/a.ts:abc")).toEqual({ kind: "malformed" });
    expect(readLinkTarget("src/a.ts:12:5")).toEqual({ kind: "malformed" });
    expect(readLinkTarget("src/a.ts:12-")).toEqual({ kind: "malformed" });
    expect(readLinkTarget("src/a.ts:12@both")).toEqual({ kind: "malformed" });
  });

  // The same three rules the anchor schema enforces, so a reference cannot ask
  // `resolveAnchor` to place a range no anchor could ever have been authored as.
  it("refuses a range that is not a line range at all", () => {
    expect(readLinkTarget("src/a.ts:0")).toEqual({ kind: "malformed" });
    expect(readLinkTarget("src/a.ts:20-10")).toEqual({ kind: "malformed" });
    expect(readLinkTarget("src/a.ts:99999999999999999999")).toEqual({ kind: "malformed" });
  });
});

describe("readPlace", () => {
  it("reads the file before the last colon, so a path may hold one", () => {
    expect(readPlace("dir/a:b.ts:12-30@deletions")).toEqual({
      file: "dir/a:b.ts",
      span: { side: "deletions", startLine: 12, endLine: 30 },
    });
    expect(readPlace("a.ts:7")).toEqual({
      file: "a.ts",
      span: { side: "additions", startLine: 7, endLine: 7 },
    });
  });

  it("refuses text that names no lines, or lines no anchor could be", () => {
    expect(readPlace("a.ts")).toBeNull();
    expect(readPlace(":12")).toBeNull();
    expect(readPlace("a.ts:0")).toBeNull();
    expect(readPlace("a.ts:30-12")).toBeNull();
    expect(readPlace("a.ts:12 ")).toBeNull();
  });
});

/** What a linear read of a crafted item below gets; it measured a few milliseconds. */
const LINEAR_BUDGET_MS = 1000;

describe("readRangeItem", () => {
  it("takes the leftmost place before a ' | ', so a note may hold separators and places", () => {
    expect(readRangeItem("a.ts:1-2 | see b.ts:3-4 | and more")).toEqual({
      file: "a.ts",
      span: { side: "additions", startLine: 1, endLine: 2 },
      note: "see b.ts:3-4 | and more",
    });
  });

  it("reads a path holding ' | ' when the item names lines", () => {
    expect(readRangeItem("a | b.ts:3")).toEqual({
      file: "a | b.ts",
      span: { side: "additions", startLine: 3, endLine: 3 },
      note: null,
    });
  });

  it("reads a whole file, with a note after the first ' | '", () => {
    expect(readRangeItem("docs/a:b.md | gone whole")).toEqual({
      file: "docs/a:b.md",
      span: null,
      note: "gone whole",
    });
  });

  it("refuses a whole-file item that reached for lines and missed", () => {
    expect(readRangeItem("a.ts:12-x")).toBeNull();
    expect(readRangeItem("a.ts:0 | note")).toBeNull();
    expect(readRangeItem(" | note")).toBeNull();
  });

  it("looks for a missed line spec in the last path segment only", () => {
    expect(readRangeItem("v:1/a.ts")).toEqual({ file: "v:1/a.ts", span: null, note: null });
    expect(readRangeItem("v/a.ts:1x")).toBeNull();
  });

  // A range item is untrusted text read in the app's main process, so each of these is a crafted
  // item at a size the quadratic reading needed seconds for (4.7 s for the first, 13 s for the
  // second at half this size), held to a fixed budget the linear reading meets in milliseconds.
  // A timing test because the cost was string scans no counter here can see; the gap is three
  // orders of magnitude, so the budget does not flake.
  it.each([
    [
      "a million characters of ' | '",
      `a.ts${" | ".repeat(333_333)}`,
      { file: "a.ts", span: null, note: " | ".repeat(333_332) },
    ],
    [
      "400,000 characters of ':1' before a '/'",
      `${":1".repeat(200_000)}/x`,
      { file: `${":1".repeat(200_000)}/x`, span: null, note: null },
    ],
  ])("reads %s in linear time", (_, item, expected) => {
    const start = performance.now();
    const read = readRangeItem(item);
    expect(performance.now() - start).toBeLessThan(LINEAR_BUDGET_MS);
    expect(read).toEqual(expected);
  });

  it("reads back what rangeItemSpelling writes", () => {
    const range = {
      file: "x:y/a | b",
      side: "deletions",
      startLine: 2,
      endLine: 9,
      note: "n: #1",
    } as const;
    expect(rangeItemSpelling(range)).toBe("x:y/a | b:2-9@deletions | n: #1");
    expect(readRangeItem(rangeItemSpelling(range))).toEqual({
      file: range.file,
      span: { side: "deletions", startLine: 2, endLine: 9 },
      note: range.note,
    });
  });
});

describe("placeSpelling", () => {
  it("writes one line without a range and the additions side without a suffix", () => {
    expect(placeSpelling({ file: "a.ts", side: "additions", startLine: 4, endLine: 4 })).toBe(
      "a.ts:4",
    );
    expect(placeSpelling({ file: "a.ts", side: "deletions", startLine: 4, endLine: 6 })).toBe(
      "a.ts:4-6@deletions",
    );
  });
});

describe("proseReferences", () => {
  it("collects path links with their label, in document order", () => {
    expect(proseReferences("see [the entry](src/a.ts) and [b](src/b.ts)").references).toEqual([
      { label: "the entry", url: "src/a.ts", path: "src/a.ts", span: null },
      { label: "b", url: "src/b.ts", path: "src/b.ts", span: null },
    ]);
  });

  it("carries the line span a reference named", () => {
    expect(proseReferences("the [caller](src/b.ts:40-44) never awaits it").references).toEqual([
      {
        label: "caller",
        url: "src/b.ts:40-44",
        path: "src/b.ts",
        span: { side: "additions", startLine: 40, endLine: 44 },
      },
    ]);
  });

  it("reaches links nested in emphasis, list items, and quotes — but not fences", () => {
    const text =
      "**see [x](src/z.ts)**\n\n- [y](src/z.ts)\n\n> [z](src/z.ts)\n\n```\n[not](a/link)\n```";
    expect(proseReferences(text).references.map((reference) => reference.label)).toEqual([
      "x",
      "y",
      "z",
    ]);
  });

  it("leaves web links alone — they open in the browser, they name no file", () => {
    const found = proseReferences("[docs](https://example.com) and https://bare.example");
    expect(found.references).toEqual([]);
    expect(found.malformed).toEqual([]);
  });

  it("reports a link that reached for the line grammar and missed, as written", () => {
    const found = proseReferences("the [caller](src/b.ts:forty) never awaits it");
    expect(found.references).toEqual([]);
    expect(found.malformed).toEqual([{ label: "caller", url: "src/b.ts:forty", why: "suffix" }]);
  });

  it("refuses a path behind a reference-style definition in every use, and leaves a web one alone", () => {
    // Full, collapsed and shortcut uses all resolve through a definition, which is the node
    // read: the form is refused once per definition however many times it is used.
    const text = [
      "See [x][r], [src/a.ts][] and [lbl].",
      "",
      "[r]: src/a.ts:12",
      "[src/a.ts]: src/a.ts",
      "[lbl]: src/b.ts:nope",
      "[web]: https://example.com",
    ].join("\n");
    const found = proseReferences(text);
    expect(found.references).toEqual([]);
    expect(found.malformed).toEqual([
      { label: "r", url: "src/a.ts:12", why: "definition" },
      { label: "src/a.ts", url: "src/a.ts", why: "definition" },
      { label: "lbl", url: "src/b.ts:nope", why: "definition" },
    ]);
    expect(placedReferences(text)).toEqual([]);
  });

  it("takes the label from the link's own text, markers and all stripped", () => {
    expect(proseReferences("[the **entry** `point`](src/a.ts)").references).toEqual([
      { label: "the entry point", url: "src/a.ts", path: "src/a.ts", span: null },
    ]);
  });
});

describe("placedReferences", () => {
  it("places each reference by its source offsets, label markup kept as written", () => {
    const text = 'see [`retry()`](src/a.ts:12-14) and [b](src/b.ts "why")';
    const placed = placedReferences(text);
    expect(placed.map((reference) => text.slice(reference.start, reference.end))).toEqual([
      "[`retry()`](src/a.ts:12-14)",
      '[b](src/b.ts "why")',
    ]);
    expect(placed[0]).toMatchObject({
      label: "retry()",
      labelSource: "`retry()`",
      path: "src/a.ts",
      span: { side: "additions", startLine: 12, endLine: 14 },
      title: null,
    });
    expect(placed[1]).toMatchObject({ labelSource: "b", title: "why" });
  });

  it("finds exactly the references proseReferences reads — never one inside code", () => {
    const text =
      "`[a](src/a.ts)` [b](src/b.ts) [web](https://x.dev) [bad](src/c.ts:x)\n\n```\n[c](src/c.ts)\n```";
    expect(placedReferences(text).map((reference) => reference.path)).toEqual(
      proseReferences(text).references.map((reference) => reference.path),
    );
    expect(placedReferences(text).map((reference) => reference.path)).toEqual(["src/b.ts"]);
  });

  it("gives a label-less link an empty label source", () => {
    expect(placedReferences("[](src/a.ts)")[0]?.labelSource).toBe("");
  });
});

describe("remarkFileReferences", () => {
  /** Every link the plugin leaves in the tree, run as the renderer runs it. */
  const promote = (text: string, files: string[]): string[] => {
    const processor = unified()
      .use(remarkParse)
      .use(remarkFileReferences(new Set(files)));
    const tree = processor.runSync(parseMarkdown(text));
    const links: string[] = [];
    visit(tree, "link", (node) => {
      links.push(node.url);
    });
    return links;
  };

  it("promotes a code span that names a diff file to a link", () => {
    expect(promote("see `src/a.ts` now", ["src/a.ts"])).toEqual(["src/a.ts"]);
  });

  it("promotes a span that names a line of a diff file, suffix and all", () => {
    expect(promote("see `src/a.ts:12-20` now", ["src/a.ts"])).toEqual(["src/a.ts:12-20"]);
  });

  it("leaves a code span that names nothing in the diff as code", () => {
    expect(promote("call `doThing()`", ["src/a.ts"])).toEqual([]);
  });

  // The quoted output an `evidence` field is full of: it has a colon in it, and the thing
  // before the colon is not a file in the diff, so nothing about it is a reference.
  it("leaves a quoted tool line as code", () => {
    expect(promote("`Error: nope` and `src/b.ts:12:5: warning`", ["src/a.ts"])).toEqual([]);
  });

  it("reaches a span nested inside emphasis", () => {
    expect(promote("**see `src/a.ts`**", ["src/a.ts"])).toEqual(["src/a.ts"]);
  });
});

describe("flattenMarkdown", () => {
  const plain = (text: string): string =>
    flattenMarkdown(text)
      .map((run) => run.text)
      .join("");

  it("keeps a plain sentence as one sans run", () => {
    expect(flattenMarkdown("this needs a guard")).toEqual([
      { code: false, text: "this needs a guard" },
    ]);
  });

  it("splits an inline ref into its own mono run", () => {
    expect(flattenMarkdown("call `resolveAnchor` here")).toEqual([
      { code: false, text: "call " },
      { code: true, text: "resolveAnchor" },
      { code: false, text: " here" },
    ]);
  });

  it("drops emphasis markers, keeping the words they wrapped", () => {
    expect(plain("**[BUG]** the guard is missing")).toBe("[BUG] the guard is missing");
    expect(plain("a *soft* and ~~struck~~ point")).toBe("a soft and struck point");
  });

  it("drops heading, list, and quote markers", () => {
    expect(plain("## Why\n\n- one\n- two\n\n> aside")).toBe("Why\n\none\ntwo\n\naside");
  });

  it("reads a link as its label", () => {
    expect(plain("see [the entry](src/a.ts)")).toBe("see the entry");
  });

  // A rail row is 14px and one line long: the label is the words: the line suffix is a
  // navigation target, and spending characters of a preview on `:40-44` would cost the
  // claim the room it needs.
  it("reads a line reference as its label too, suffix and all left behind", () => {
    expect(plain("the [caller](src/b.ts:40-44) never awaits it")).toBe(
      "the caller never awaits it",
    );
  });

  it("keeps a fenced block's text as one mono run", () => {
    expect(flattenMarkdown("before\n\n```ts\nconst a = 1;\n```")).toEqual([
      { code: false, text: "before\n\n" },
      { code: true, text: "const a = 1;" },
    ]);
  });

  it("merges adjacent runs of the same kind rather than fragmenting the line", () => {
    expect(flattenMarkdown("**bold** plain *soft*")).toEqual([
      { code: false, text: "bold plain soft" },
    ]);
  });

  it("leaves no trailing blank lines behind a wordless block", () => {
    expect(flattenMarkdown("text\n\n---\n")).toEqual([{ code: false, text: "text" }]);
  });

  it("returns nothing for an empty or whitespace-only body", () => {
    expect(flattenMarkdown("")).toEqual([]);
    expect(flattenMarkdown("   \n\n  ")).toEqual([]);
  });
});

describe("findingClaim", () => {
  it("reads the bold claim a body opens with, without its markers", () => {
    expect(findingClaim("**Acks are dropped on reconnect**\n\nThe resume path skips …")).toEqual([
      { code: false, text: "Acks are dropped on reconnect" },
    ]);
  });

  it("keeps code runs flagged and the spaces around them", () => {
    expect(findingClaim("**`resume()` skips the last ack**\n\nmore")).toEqual([
      { code: true, text: "resume()" },
      { code: false, text: " skips the last ack" },
    ]);
  });

  it("stops at the first line break of a body that opens with a paragraph", () => {
    expect(findingClaim("One line\nand the next")).toEqual([{ code: false, text: "One line" }]);
    expect(findingClaim("Uses `foo` badly.\n\nWhy.")).toEqual([
      { code: false, text: "Uses " },
      { code: true, text: "foo" },
      { code: false, text: " badly." },
    ]);
  });
});
