import { describe, expect, it } from "vitest";
import { fileLines, headFileOf, isHeadPath } from "./head-file";

describe("fileLines", () => {
  it("counts lines the way a diff numbers them", () => {
    expect(fileLines("")).toEqual([]);
    expect(fileLines("a")).toEqual(["a"]);
    expect(fileLines("a\n")).toEqual(["a"]);
    expect(fileLines("a\nb")).toEqual(["a", "b"]);
    expect(fileLines("a\nb\n")).toEqual(["a", "b"]);
    // A trailing blank line is a line.
    expect(fileLines("a\n\n")).toEqual(["a", ""]);
    // A carriage return stays with its line and changes no count.
    expect(fileLines("a\r\nb\r\n")).toEqual(["a\r", "b\r"]);
  });
});

describe("headFileOf", () => {
  it("reads text as its line count, and a NUL as binary", () => {
    expect(headFileOf("one\ntwo\n")).toEqual({ kind: "text", lines: 2 });
    expect(headFileOf("")).toEqual({ kind: "text", lines: 0 });
    expect(headFileOf("PNG\u0000\u0001")).toEqual({ kind: "binary" });
  });
});

describe("isHeadPath", () => {
  it("admits a repo-relative path and nothing that escapes the repository", () => {
    expect(isHeadPath("src/a.ts")).toBe(true);
    expect(isHeadPath("star*.ts")).toBe(true);
    expect(isHeadPath("../etc/passwd")).toBe(false);
    expect(isHeadPath("src/../../x")).toBe(false);
    expect(isHeadPath("/etc/passwd")).toBe(false);
    expect(isHeadPath("")).toBe(false);
  });
});
