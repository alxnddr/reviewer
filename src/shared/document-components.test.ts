import { describe, expect, it } from "vitest";
import {
  DOCUMENT_TAGS,
  TAG_NAMES,
  TagLocation,
  chapterMatches,
  findingMatches,
  findingOverlaps,
  readTag,
  tagChapters,
  tagFindings,
  tagLocations,
  type RawTag,
} from "./document-components";
import { documentTags, parseDocument, rawTagOf } from "./document";

// The catalog's one reading of a tag — the function the gate reports from and the renderer
// draws from — and the location spelling every tag that names code will take.

function raw(overrides: Partial<RawTag> = {}): RawTag {
  return {
    name: "Callout",
    placement: "block",
    attributes: [{ kind: "literal", name: "tone", value: "risk" }],
    hasChildren: true,
    ...overrides,
  };
}

describe("readTag", () => {
  it("reads a catalog tag's attributes through its schema", () => {
    expect(readTag(raw())).toEqual({
      ok: true,
      tag: { name: "Callout", attributes: { tone: "risk" } },
    });
    expect(readTag(raw({ attributes: [] }))).toEqual({
      ok: true,
      tag: { name: "Callout", attributes: { tone: "note" } },
    });
  });

  it("tells a tag from a newer catalog apart from HTML", () => {
    expect(readTag(raw({ name: "Timeline" }))).toMatchObject({
      ok: false,
      name: "Timeline",
      issue: { kind: "unknownTag" },
    });
    for (const name of ["kbd", "details", "br", "Callout.Body", "svg:rect"]) {
      expect(readTag(raw({ name }))).toMatchObject({ ok: false, issue: { kind: "htmlTag" } });
    }
    expect(readTag(raw({ name: null }))).toMatchObject({ issue: { kind: "fragment" } });
  });

  it("refuses every attribute that is not a string literal, naming which kind it was", () => {
    expect(readTag(raw({ attributes: [{ kind: "spread" }] })).ok).toBe(false);
    expect(readTag(raw({ attributes: [{ kind: "expression", name: "tone" }] }))).toMatchObject({
      issue: { kind: "expressionAttribute", attribute: "tone" },
    });
    expect(readTag(raw({ attributes: [{ kind: "valueless", name: "tone" }] }))).toMatchObject({
      issue: { kind: "valuelessAttribute", attribute: "tone" },
    });
  });

  it("refuses class and style as their own mistake, and a repeated attribute", () => {
    for (const name of ["class", "className", "style"]) {
      expect(readTag(raw({ attributes: [{ kind: "literal", name, value: "x" }] }))).toMatchObject({
        issue: { kind: "styleAttribute", attribute: name },
      });
    }
    const twice = raw({
      attributes: [
        { kind: "literal", name: "tone", value: "risk" },
        { kind: "literal", name: "tone", value: "note" },
      ],
    });
    expect(readTag(twice)).toMatchObject({
      issue: { kind: "duplicateAttribute", attribute: "tone" },
    });
  });

  it("refuses an attribute named __proto__ rather than losing it to the prototype setter", () => {
    const reading = readTag(
      raw({
        attributes: [
          { kind: "literal", name: "__proto__", value: "x" },
          { kind: "literal", name: "tone", value: "risk" },
        ],
      }),
    );
    expect(reading).toMatchObject({ ok: false, issue: { kind: "badAttributes" } });
  });

  it("names the attribute a schema issue is about", () => {
    const reading = readTag(
      raw({
        attributes: [
          { kind: "literal", name: "tone", value: "danger" },
          { kind: "literal", name: "title", value: "x" },
        ],
      }),
    );
    expect(reading.ok).toBe(false);
    if (reading.ok || reading.issue.kind !== "badAttributes") {
      throw new Error("expected an attribute problem");
    }
    expect(reading.issue.issues.some((issue) => issue.startsWith("tone: "))).toBe(true);
    expect(reading.issue.issues.some((issue) => issue.includes("title"))).toBe(true);
  });

  it("refuses a block tag standing inside a sentence", () => {
    expect(readTag(raw({ placement: "inline" }))).toMatchObject({
      issue: { kind: "placement", expected: "block" },
    });
  });
});

describe("readTag on <Diff>", () => {
  function diff(overrides: Partial<RawTag> = {}): RawTag {
    return {
      name: "Diff",
      placement: "block",
      attributes: [{ kind: "literal", name: "at", value: "src/protocol.ts:12-30" }],
      hasChildren: false,
      ...overrides,
    };
  }

  it("reads its location through the reference spelling, and an optional title", () => {
    expect(readTag(diff())).toEqual({
      ok: true,
      tag: {
        name: "Diff",
        attributes: {
          at: { path: "src/protocol.ts", span: { side: "additions", startLine: 12, endLine: 30 } },
        },
      },
    });
    const titled = diff({
      attributes: [
        { kind: "literal", name: "at", value: "a.ts:4@deletions" },
        { kind: "literal", name: "title", value: "  The old guard  " },
      ],
    });
    expect(readTag(titled)).toMatchObject({
      ok: true,
      tag: { attributes: { title: "The old guard", at: { span: { side: "deletions" } } } },
    });
  });

  it("refuses a missing location, a whole file, an empty title, content, and a sentence", () => {
    expect(readTag(diff({ attributes: [] }))).toMatchObject({ issue: { kind: "badAttributes" } });
    const wholeFile = diff({ attributes: [{ kind: "literal", name: "at", value: "src/a.ts" }] });
    expect(readTag(wholeFile)).toMatchObject({ issue: { kind: "badAttributes" } });
    const emptyTitle = diff({
      attributes: [
        { kind: "literal", name: "at", value: "a.ts:1" },
        { kind: "literal", name: "title", value: " " },
      ],
    });
    expect(readTag(emptyTitle)).toMatchObject({ issue: { kind: "badAttributes" } });
    expect(readTag(diff({ hasChildren: true }))).toMatchObject({
      issue: { kind: "unexpectedChildren" },
    });
    expect(readTag(diff({ placement: "inline" }))).toMatchObject({
      issue: { kind: "placement", expected: "block" },
    });
  });

  it("refuses the file/lines/side spelling a location is not", () => {
    const spelt = diff({
      attributes: [
        { kind: "literal", name: "file", value: "a.ts" },
        { kind: "literal", name: "lines", value: "1-3" },
      ],
    });
    const reading = readTag(spelt);
    expect(reading).toMatchObject({ ok: false, issue: { kind: "badAttributes" } });
    if (reading.ok || reading.issue.kind !== "badAttributes") {
      throw new Error("expected an attribute problem");
    }
    expect(reading.issue.issues).toContain("file: not an attribute of <Diff>");
  });
});

describe("tagLocations", () => {
  it("names a Diff's location, held to the hunk rule, and nothing for a Callout", () => {
    const reading = readTag({
      name: "Diff",
      placement: "block",
      attributes: [{ kind: "literal", name: "at", value: "src/a.ts:3-5" }],
      hasChildren: false,
    });
    expect(reading.ok ? tagLocations(reading.tag) : null).toEqual([
      {
        attribute: "at",
        location: { path: "src/a.ts", span: { side: "additions", startLine: 3, endLine: 5 } },
        rule: "hunk",
      },
    ]);
    const callout = readTag(raw());
    expect(callout.ok ? tagLocations(callout.tag) : null).toEqual([]);
  });
});

describe("readTag on <Code>", () => {
  function code(at: string): RawTag {
    return {
      name: "Code",
      placement: "block",
      attributes: [{ kind: "literal", name: "at", value: at }],
      hasChildren: false,
    };
  }

  it("reads its location as a <Diff>'s is, held to the head rule", () => {
    const reading = readTag(code("src/acks.ts:20-34"));
    expect(reading.ok ? tagLocations(reading.tag) : null).toEqual([
      {
        attribute: "at",
        location: { path: "src/acks.ts", span: { side: "additions", startLine: 20, endLine: 34 } },
        rule: "head",
      },
    ]);
  });

  it("refuses the old side, which the head does not have, with the fix", () => {
    const reading = readTag(code("src/acks.ts:20-34@deletions"));
    if (reading.ok || reading.issue.kind !== "badAttributes") {
      throw new Error("expected an attribute problem");
    }
    expect(reading.issue.issues).toEqual([
      expect.stringContaining(
        "at: reads the file at the review's head, which has no @deletions side",
      ),
    ]);
  });
});

describe("readTag on <Compare>", () => {
  function compare(left: string, right: string, extra: RawTag["attributes"] = []): RawTag {
    return {
      name: "Compare",
      placement: "block",
      attributes: [
        { kind: "literal", name: "left", value: left },
        { kind: "literal", name: "right", value: right },
        ...extra,
      ],
      hasChildren: false,
    };
  }

  it("reads both sides as locations held to the lines rule, the old side allowed", () => {
    const reading = readTag(compare("src/old.ts:10-31@deletions", "src/new.ts:4-27"));
    expect(reading.ok ? tagLocations(reading.tag) : null).toEqual([
      {
        attribute: "left",
        location: { path: "src/old.ts", span: { side: "deletions", startLine: 10, endLine: 31 } },
        rule: "lines",
      },
      {
        attribute: "right",
        location: { path: "src/new.ts", span: { side: "additions", startLine: 4, endLine: 27 } },
        rule: "lines",
      },
    ]);
    expect(reading.ok ? tagChapters(reading.tag) : null).toEqual([]);
  });

  it("needs both sides, as locations, and holds nothing", () => {
    const one = readTag({ ...compare("a.ts:1", "b.ts:1"), attributes: [] });
    expect(one).toMatchObject({ ok: false, issue: { kind: "badAttributes" } });
    expect(readTag(compare("a.ts", "b.ts:1"))).toMatchObject({
      ok: false,
      issue: { kind: "badAttributes" },
    });
    expect(readTag({ ...compare("a.ts:1", "b.ts:1"), hasChildren: true })).toMatchObject({
      ok: false,
      issue: { kind: "unexpectedChildren" },
    });
  });
});

describe("readTag on <Chapter>", () => {
  function chapter(label: string, overrides: Partial<RawTag> = {}): RawTag {
    return {
      name: "Chapter",
      placement: "inline",
      attributes: [{ kind: "literal", name: "label", value: label }],
      hasChildren: false,
      ...overrides,
    };
  }

  it("names the layer it links by its label, as written, and no location", () => {
    const reading = readTag(chapter("Subscription contract"));
    expect(reading.ok ? tagChapters(reading.tag) : null).toEqual([
      { attribute: "label", label: "Subscription contract" },
    ]);
    expect(reading.ok ? tagLocations(reading.tag) : null).toEqual([]);
    // Content is optional: the words to link, or the label when there are none.
    expect(readTag(chapter("Backoff", { hasChildren: true })).ok).toBe(true);
  });

  it("sits inside a sentence, and refuses an empty label", () => {
    expect(readTag(chapter("Backoff", { placement: "block" }))).toMatchObject({
      ok: false,
      issue: { kind: "placement", expected: "inline" },
    });
    expect(readTag(chapter(""))).toMatchObject({ ok: false, issue: { kind: "badAttributes" } });
  });

  it("reads a chapter written alone on its line as part of a paragraph", () => {
    const parsed = parseDocument("<Chapter label='Backoff' />\n");
    const [tag] = parsed.ok ? documentTags(parsed.tree) : [];
    expect(tag === undefined ? null : readTag(rawTagOf(tag)).ok).toBe(true);
  });
});

describe("focus on <Diff> and <Code>", () => {
  function figure(name: "Diff" | "Code", at: string, focus: string): RawTag {
    return {
      name,
      placement: "block",
      attributes: [
        { kind: "literal", name: "at", value: at },
        { kind: "literal", name: "focus", value: focus },
      ],
      hasChildren: false,
    };
  }

  it("reads a line or a range of lines inside at, in at's numbering", () => {
    expect(readTag(figure("Diff", "a.ts:12-30", "18-19"))).toMatchObject({
      ok: true,
      tag: { attributes: { focus: { startLine: 18, endLine: 19 } } },
    });
    expect(readTag(figure("Code", "a.ts:20-34", "27"))).toMatchObject({
      ok: true,
      tag: { attributes: { focus: { startLine: 27, endLine: 27 } } },
    });
    // An @deletions slice's focus is in the old side's numbers, as its at is.
    expect(readTag(figure("Diff", "a.ts:4-9@deletions", "4-9")).ok).toBe(true);
  });

  it("refuses a focus outside at, saying both ranges", () => {
    const reading = readTag(figure("Diff", "a.ts:12-30", "28-31"));
    if (reading.ok || reading.issue.kind !== "badAttributes") {
      throw new Error("expected an attribute problem");
    }
    expect(reading.issue.issues).toEqual([
      "focus: lines 28-31 are not inside at (12-30) — focus names lines the figure shows",
    ]);
    expect(readTag(figure("Code", "a.ts:20-34", "1")).ok).toBe(false);
  });

  it("refuses a focus that is not a line range — a path, a side, a backwards range, zero", () => {
    for (const focus of ["a.ts:18", "18@deletions", "19-18", "0", "18-", "x"]) {
      const reading = readTag(figure("Diff", "a.ts:1-30", focus));
      expect(reading).toMatchObject({ ok: false, issue: { kind: "badAttributes" } });
    }
  });

  it("refuses focus on a tag that draws no lines of one range", () => {
    const compare = readTag({
      name: "Compare",
      placement: "block",
      attributes: [
        { kind: "literal", name: "left", value: "a.ts:1-3" },
        { kind: "literal", name: "right", value: "b.ts:1-3" },
        { kind: "literal", name: "focus", value: "1" },
      ],
      hasChildren: false,
    });
    expect(compare).toMatchObject({ ok: false, issue: { kind: "badAttributes" } });
  });
});

describe("mode on <Compare>", () => {
  function compare(mode: string | null): RawTag {
    return {
      name: "Compare",
      placement: "block",
      attributes: [
        { kind: "literal", name: "left", value: "a.ts:1-3@deletions" },
        { kind: "literal", name: "right", value: "b.css:1-4" },
        ...(mode === null ? [] : [{ kind: "literal" as const, name: "mode", value: mode }]),
      ],
      hasChildren: false,
    };
  }

  it("reads diff by default, and side when asked", () => {
    expect(readTag(compare(null))).toMatchObject({
      ok: true,
      tag: { attributes: { mode: "diff" } },
    });
    expect(readTag(compare("side"))).toMatchObject({
      ok: true,
      tag: { attributes: { mode: "side" } },
    });
  });

  it("refuses a mode it does not draw", () => {
    expect(readTag(compare("split"))).toMatchObject({
      ok: false,
      issue: { kind: "badAttributes" },
    });
  });
});

describe("readTag on <Finding>", () => {
  function finding(at: string, overrides: Partial<RawTag> = {}): RawTag {
    return {
      name: "Finding",
      placement: "block",
      attributes: [{ kind: "literal", name: "at", value: at }],
      hasChildren: false,
      ...overrides,
    };
  }

  it("names a comment by its place, and nothing placed against the diff or a layer", () => {
    const reading = readTag(finding("src/client.ts:40-52@deletions"));
    expect(reading.ok ? tagFindings(reading.tag) : null).toEqual([
      {
        attribute: "at",
        location: {
          path: "src/client.ts",
          span: { side: "deletions", startLine: 40, endLine: 52 },
        },
      },
    ]);
    expect(reading.ok ? tagLocations(reading.tag) : null).toEqual([]);
    expect(reading.ok ? tagChapters(reading.tag) : null).toEqual([]);
  });

  it("is a block that holds nothing, and needs a place with lines", () => {
    expect(readTag(finding("a.ts:1", { placement: "inline" }))).toMatchObject({
      ok: false,
      issue: { kind: "placement", expected: "block" },
    });
    expect(readTag(finding("a.ts:1", { hasChildren: true }))).toMatchObject({
      ok: false,
      issue: { kind: "unexpectedChildren" },
    });
    expect(readTag(finding("a.ts"))).toMatchObject({ ok: false, issue: { kind: "badAttributes" } });
  });

  it("is named by no other tag's reading", () => {
    const callout = readTag(raw());
    expect(callout.ok ? tagFindings(callout.tag) : null).toEqual([]);
  });
});

describe("findingMatches", () => {
  const comment = (
    file: string,
    side: "additions" | "deletions",
    startLine: number,
    endLine: number,
  ) => ({
    file,
    side,
    startLine,
    endLine,
  });
  const at = (
    path: string,
    side: "additions" | "deletions",
    startLine: number,
    endLine: number,
  ) => ({
    path,
    span: { side, startLine, endLine },
  });
  const comments = [
    comment("a.ts", "additions", 10, 14),
    comment("a.ts", "additions", 12, 12),
    comment("a.ts", "deletions", 12, 12),
    comment("b.ts", "additions", 12, 12),
    comment("c.ts", "additions", 5, 5),
    comment("c.ts", "additions", 5, 5),
  ];

  it("takes the comment whose anchor is exactly the place, though others overlap it", () => {
    expect(findingMatches(comments, at("a.ts", "additions", 12, 12))).toEqual([comments[1]]);
    expect(findingMatches(comments, at("a.ts", "additions", 10, 14))).toEqual([comments[0]]);
  });

  it("matches nothing on overlap alone — a line inside a comment's range is not its anchor", () => {
    expect(findingMatches(comments, at("a.ts", "additions", 13, 20))).toEqual([]);
    expect(findingMatches(comments, at("a.ts", "additions", 11, 12))).toEqual([]);
  });

  it("never crosses a side or a file, and folds nothing", () => {
    expect(findingMatches(comments, at("a.ts", "deletions", 10, 11))).toEqual([]);
    expect(findingMatches(comments, at("A.ts", "additions", 12, 12))).toEqual([]);
    expect(findingMatches(comments, at("b.ts", "additions", 13, 13))).toEqual([]);
  });

  it("returns both of two comments on one anchor, so a caller can refuse the ambiguity", () => {
    expect(findingMatches(comments, at("c.ts", "additions", 5, 5))).toHaveLength(2);
  });
});

describe("findingOverlaps", () => {
  const comments = [
    { file: "a.ts", side: "additions", startLine: 10, endLine: 14 },
    { file: "a.ts", side: "additions", startLine: 12, endLine: 12 },
    { file: "a.ts", side: "deletions", startLine: 12, endLine: 12 },
  ];

  it("offers the comments on that file and side whose lines the place overlaps", () => {
    const place = (startLine: number, endLine: number) => ({
      path: "a.ts",
      span: { side: "additions" as const, startLine, endLine },
    });
    expect(findingOverlaps(comments, place(13, 20))).toEqual([comments[0]]);
    expect(findingOverlaps(comments, place(11, 12))).toEqual([comments[0], comments[1]]);
    expect(findingOverlaps(comments, place(15, 20))).toEqual([]);
  });
});

describe("chapterMatches", () => {
  const layers = [{ label: "Backoff" }, { label: "Wire" }, { label: "Wire" }, { label: "backoff" }];

  it("matches a label exactly — no trimming, no case folding", () => {
    expect(chapterMatches(layers, "Backoff")).toEqual([{ label: "Backoff" }]);
    expect(chapterMatches(layers, "Backoff ")).toEqual([]);
    expect(chapterMatches(layers, "BACKOFF")).toEqual([]);
  });

  it("returns every layer that carries a shared label, so a caller can refuse the ambiguity", () => {
    expect(chapterMatches(layers, "Wire")).toHaveLength(2);
  });
});

describe("the catalog", () => {
  it("parses and accepts every tag's own example", () => {
    // The example is what `rvw components` shows an author: one that the gate refused
    // would teach the wrong thing.
    for (const name of TAG_NAMES) {
      const parsed = parseDocument(DOCUMENT_TAGS[name].example);
      expect(parsed.ok).toBe(true);
      const tags = parsed.ok ? documentTags(parsed.tree) : [];
      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) {
        expect(readTag(rawTagOf(tag)).ok).toBe(true);
      }
    }
  });

  it("names its tags in PascalCase, the only names the parser leaves for the catalog", () => {
    for (const name of TAG_NAMES) {
      expect(name).toMatch(/^[A-Z][A-Za-z0-9]*$/u);
    }
  });
});

describe("TagLocation", () => {
  it("reads the reference spelling, side and all", () => {
    expect(TagLocation.parse("src/protocol.ts:12-30")).toEqual({
      path: "src/protocol.ts",
      span: { side: "additions", startLine: 12, endLine: 30 },
    });
    expect(TagLocation.parse("a.ts:4@deletions")).toEqual({
      path: "a.ts",
      span: { side: "deletions", startLine: 4, endLine: 4 },
    });
  });

  it("refuses a whole file, a URL, and a malformed range", () => {
    for (const value of ["src/a.ts", "https://x.dev/a:1", "src/a.ts:20-10", "src/a.ts:abc"]) {
      expect(TagLocation.safeParse(value).success).toBe(false);
    }
  });
});
