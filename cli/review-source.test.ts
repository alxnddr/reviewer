import { describe, expect, it } from "vitest";
import type { ReviewFiles } from "../src/shared/review-files/names";
import { existingOverview, sourceError } from "./review-source";

// The sentences a refused read is said in. Only the ones that depend on which form was read are
// here; the rest are one fixed sentence each.

describe("sourceError", () => {
  it("says a duplicate is in the zip for a zip, and two spellings in the folder for a folder", () => {
    const failure = { ok: false, code: "duplicateEntry", name: "findings" } as const;
    expect(sourceError("/r/x.reviewer.zip", failure).message).toBe(
      "cannot read /r/x.reviewer.zip: the entry findings is in the zip twice",
    );
    for (const folder of ["/r/x.reviewer", "/repo/.rvw/review"]) {
      expect(sourceError(folder, failure).message).toBe(
        `cannot read ${folder}: the entry findings is in the folder twice, under two spellings that differ only in case or Unicode form`,
      );
    }
  });
});

describe("existingOverview", () => {
  const files = (text: string): ReviewFiles =>
    new Map([["review.md", new TextEncoder().encode(text)]]);

  it("reads because and about, so add overview --replace keeps them", () => {
    expect(
      existingOverview(
        files("---\ntitle: T\nverdict: ready\nbecause: B.\nabout: A.\n---\nBody.\n"),
      ),
    ).toEqual({
      kind: "authored",
      title: "T",
      verdict: "ready",
      because: "B.",
      about: "A.",
      body: "Body.",
    });
  });

  it("takes only init's empty title as the placeholder, not one beside an about", () => {
    expect(existingOverview(files("---\ntitle:\n---\n"))).toEqual({ kind: "placeholder" });
    expect(existingOverview(files("---\ntitle:\nabout: A.\n---\n"))).toEqual({
      kind: "authored",
      title: "",
      verdict: undefined,
      because: undefined,
      about: "A.",
      body: "",
    });
  });
});
