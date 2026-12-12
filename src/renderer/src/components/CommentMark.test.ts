import { describe, expect, it } from "vitest";
import { CommentResolution } from "../../../shared/review-progress";
import { commentMarkLabel, markMeaning } from "@/components/CommentMark";

// The menu itself is portalled and closed until clicked, so a static render shows none of
// it; what is pinned here is the pure half it draws from. Not the sentences — a test that
// repeats a sentence is a second copy of it — but the two properties the wording was added
// to buy: no two words are explained alike (the reader's question was that `skipped` and
// `disagree` read as one thing), and the rail's hint explains a word the way the menu did.

describe("markMeaning", () => {
  it("explains every word, and no two of them the same way", () => {
    for (const onPullRequest of [false, true]) {
      const meanings = CommentResolution.options.map((word) => markMeaning(word, onPullRequest));
      expect(meanings.every((meaning) => meaning.trim().length > 0)).toBe(true);
      expect(new Set(meanings).size).toBe(CommentResolution.options.length);
    }
  });

  it("is a caption, not a sentence: the hint supplies the full stop", () => {
    for (const word of CommentResolution.options) {
      expect(markMeaning(word, false)).not.toMatch(/[.!?]$/u);
      expect(markMeaning(word, true)).not.toMatch(/[.!?]$/u);
    }
  });

  it("on a pull request, adds that skipped and disagree hold a comment back from posting, and keeps the meaning", () => {
    for (const word of ["skipped", "disagree"] as const) {
      expect(markMeaning(word, true)).toBe(`${markMeaning(word, false)}. Not posted with the rest`);
    }
    expect(markMeaning("addressed", true)).toBe(markMeaning("addressed", false));
  });
});

describe("commentMarkLabel", () => {
  it("says nothing about an unmarked comment", () => {
    expect(commentMarkLabel(null, false)).toBeNull();
  });

  it("carries the menu's meaning for the word, in the first person", () => {
    for (const onPullRequest of [false, true]) {
      for (const word of CommentResolution.options) {
        const label = commentMarkLabel(word, onPullRequest);
        expect(label).toMatch(/^You /u);
        expect(label).toContain(`${markMeaning(word, onPullRequest)}.`);
      }
    }
  });
});
