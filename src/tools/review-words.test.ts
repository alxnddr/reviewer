import { describe, expect, it } from "vitest";
import { overviewProseWords, overviewWordsLine, overviewWordsOf } from "./review-words";

// The overview word count is a rule an author trims against, so each inclusion and exclusion
// the header states is pinned here by a body that differs only in that one construct.

describe("overviewProseWords", () => {
  it("counts paragraphs, list items, blockquotes and callout text", () => {
    expect(overviewProseWords("One two three.")).toBe(3);
    expect(overviewProseWords("- one two\n- three\n\n1. four")).toBe(4);
    expect(overviewProseWords("> one two")).toBe(2);
    expect(overviewProseWords("<Callout tone='risk'>\nOne two three\n</Callout>")).toBe(3);
    // One-line callout, lifted out of its paragraph by the placement pass: still counted once.
    expect(overviewProseWords("<Callout>One two</Callout>")).toBe(2);
  });

  it("counts the words of links and emphasis, not their markup", () => {
    expect(overviewProseWords("**Bold** [a link](src/a.ts) and _more_")).toBe(5);
    expect(overviewProseWords("See <Chapter label='Parser'>the parser</Chapter> now.")).toBe(4);
  });

  it("does not count headings, tables, code, or tag attributes", () => {
    expect(overviewProseWords("# A heading of five words\n\nTwo words.")).toBe(2);
    expect(overviewProseWords("| a b | c |\n|---|---|\n| d e f | g |\n\nTwo words.")).toBe(2);
    expect(overviewProseWords("```ts\nconst a = b;\n```\n\nTwo words.")).toBe(2);
    expect(overviewProseWords("```mermaid\nflowchart LR\n  A --> B\n```\n\nTwo words.")).toBe(2);
    expect(overviewProseWords("Calls `parse the thing` here.")).toBe(2);
    expect(
      overviewProseWords(
        "<Diff at='src/a.ts:1-2' title='a long caption of words' />\n\nTwo words.",
      ),
    ).toBe(2);
  });

  it("counts a field that does not parse the way the app falls back to drawing it", () => {
    expect(overviewProseWords("one <b>two")).toBeGreaterThan(0);
  });
});

describe("overviewWordsOf", () => {
  it("reads an untrusted draft or artifact: 0 without an overview, null when unreadable", () => {
    expect(overviewWordsOf({ overview: { title: "T", body: "One two." } })).toBe(2);
    expect(overviewWordsOf({ comments: [] })).toBe(0);
    expect(overviewWordsOf({ overview: { title: "T" } })).toBeNull();
    expect(overviewWordsOf({ overview: "text" })).toBeNull();
    expect(overviewWordsOf([])).toBeNull();
  });
});

describe("overviewWordsLine", () => {
  it("is the one line every gated run prints", () => {
    expect(overviewWordsLine(312)).toBe("overview prose: 312 words (aim 100–250; warns past 400)");
    expect(overviewWordsLine(1)).toBe("overview prose: 1 word (aim 100–250; warns past 400)");
  });
});
