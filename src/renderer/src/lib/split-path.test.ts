import { describe, expect, it } from "vitest";
import { splitPath } from "./split-path";

describe("splitPath", () => {
  it("cuts at the last slash, the name after it and the directory before", () => {
    expect(splitPath("src/lib/diff/walk.ts")).toEqual({ dir: "src/lib/diff", name: "walk.ts" });
  });

  it("gives a file at the repository's root no directory", () => {
    expect(splitPath("README.md")).toEqual({ dir: "", name: "README.md" });
  });
});
