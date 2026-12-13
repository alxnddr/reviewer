import { describe, expect, it } from "vitest";
import {
  appendedNames,
  byNumberedName,
  classifyPath,
  findingStems,
  namePrefix,
  numberedName,
  numberedNames,
  numberedPrefix,
  lookupId,
  prefixIs,
  prefixNumber,
  slotAfter,
  slugOfName,
} from "./names";

// The grammar's edges a round trip does not reach: names no tool writes, and orders past the
// prefix width tools start at.

describe("classifyPath", () => {
  it("ignores what Finder and Compress add, and nothing else", () => {
    expect(classifyPath(".DS_Store")).toEqual({ kind: "ignored" });
    expect(classifyPath("layers/._010-a.md")).toEqual({ kind: "ignored" });
    expect(classifyPath("__MACOSX/review.md")).toEqual({ kind: "ignored" });
    expect(classifyPath("layers/../review.md")).toEqual({ kind: "unknown" });
  });

  it("reads a layer by its folders and stem, and an index as its folder's own file", () => {
    expect(classifyPath("layers/020-callers/index.md")).toEqual({
      kind: "layer",
      folders: ["020-callers"],
      stem: null,
    });
    expect(classifyPath("layers/020-callers/010-setup.md")).toEqual({
      kind: "layer",
      folders: ["020-callers"],
      stem: "010-setup",
    });
    expect(classifyPath("layers/index.md")).toEqual({ kind: "unknown" });
    expect(classifyPath("layers/010-a.evidence.md")).toEqual({ kind: "unknown" });
  });

  it("allows an index at the deepest level and refuses a layer beneath it from its name", () => {
    expect(classifyPath("layers/010-a/010-b/010-c/010-d/010-e/index.md").kind).toBe("layer");
    expect(classifyPath("layers/010-a/010-b/010-c/010-d/010-e/010-f.md")).toEqual({
      kind: "tooDeep",
      depth: 6,
    });
  });

  it("reads a finding's three files by part", () => {
    expect(classifyPath("findings/010-x.postable.md")).toEqual({
      kind: "finding",
      stem: "010-x",
      part: "postable",
    });
    expect(classifyPath("findings/sub/010-x.md")).toEqual({ kind: "unknown" });
  });
});

describe("byNumberedName", () => {
  it("orders prefixes as numbers, then whole names", () => {
    expect(
      ["1000-a.md", "0990-b.md", "990-a.md", "010-z", "010-z.md"].toSorted(byNumberedName),
    ).toEqual(["010-z", "010-z.md", "0990-b.md", "990-a.md", "1000-a.md"]);
  });
});

describe("numberedNames", () => {
  it("steps by ten, slugs the text, folds accents and numbers a repeated slug", () => {
    expect(
      numberedNames(["Résumé **parse**", "Résumé parse", "中文", "x".repeat(60)], "layer"),
    ).toEqual(["010-resume-parse", "020-resume-parse-2", "030-layer", `040-${"x".repeat(48)}`]);
  });
});

describe("numberedName and slotAfter: one more entry among those there", () => {
  it("spells a name as numberedNames does, a taken slug numbered on", () => {
    expect(numberedName(30, "Rerun discards edits!", "finding", new Set())).toBe(
      "030-rerun-discards-edits",
    );
    expect(numberedName(1000, "x", "finding", new Set(["x", "x-2"]))).toBe("1000-x-3");
    expect(numberedName(40, "—", "finding", new Set())).toBe("040-finding");
    expect(numberedNames(["A", "A"], "layer")).toEqual(["010-a", "020-a-2"]);
  });

  it("puts a new entry at the next ten after the last, or at 010 in an empty folder", () => {
    expect(slotAfter([], null)).toEqual({ ok: true, prefix: 10 });
    expect(slotAfter(["020-b", "010-a"], null)).toEqual({ ok: true, prefix: 30 });
    expect(slotAfter(["010-a", "035-c"], null)).toEqual({ ok: true, prefix: 40 });
  });

  it("inserts halfway between an entry and the next, while a number lies between", () => {
    expect(slotAfter(["010-a", "020-b"], "010-a")).toEqual({ ok: true, prefix: 15 });
    expect(slotAfter(["010-a", "015-b", "020-c"], "010-a")).toEqual({ ok: true, prefix: 12 });
    expect(slotAfter(["010-a", "020-b"], "020-b")).toEqual({ ok: true, prefix: 30 });
  });

  it("finds no slot between two entries a number apart, and never renumbers", () => {
    expect(slotAfter(["010-a", "011-b"], "010-a")).toEqual({
      ok: false,
      after: "010-a",
      next: "011-b",
    });
    expect(slotAfter(["010-a", "010-b"], "010-a")).toEqual({
      ok: false,
      after: "010-a",
      next: "010-b",
    });
  });

  it("reads a prefix as a number, or null past what it can count", () => {
    expect(prefixNumber("030-x")).toBe(30);
    expect(prefixNumber(`${"9".repeat(400)}-x`)).toBeNull();
    expect(slugOfName("030-rerun-x")).toBe("rerun-x");
  });
});

describe("appendedNames: what rvw add finding and rvw carry --into name", () => {
  it("names a folder written whole exactly as numberedNames does, prefix by numberedPrefix", () => {
    const texts = ["A", "A", "—"];
    const appended = appendedNames([], texts, "finding");
    expect(appended).toEqual({ ok: true, names: numberedNames(texts, "finding") });
    expect(numberedNames(texts, "finding").map((name) => namePrefix(name))).toEqual(
      texts.map((_, index) => numberedPrefix(index + 1)),
    );
  });

  it("goes on from the next ten after the last, past a halfway id, numbering on the folder's slugs", () => {
    expect(appendedNames(["010-a", "015-b"], ["b", "c"], "finding")).toEqual({
      ok: true,
      names: ["020-b-2", "030-c"],
    });
  });

  it("names one at a time exactly what it names all at once", () => {
    const folder = ["010-a", "055-x"];
    const all = appendedNames(folder, ["x", "y", "x"], "finding");
    const oneByOne: string[] = [];
    for (const text of ["x", "y", "x"]) {
      const next = appendedNames([...folder, ...oneByOne], [text], "finding");
      oneByOne.push(...(next.ok ? next.names : []));
    }
    expect(all).toEqual({ ok: true, names: oneByOne });
    expect(oneByOne).toEqual(["060-x-2", "070-y", "080-x-3"]);
  });

  it("refuses to go on past a prefix too long to count", () => {
    const huge = `${"9".repeat(400)}-x`;
    expect(appendedNames(["010-a", huge], ["b"], "finding")).toEqual({ ok: false, after: huge });
  });
});

describe("ids", () => {
  it("reads a bare id against a name's prefix as a number, a halfway id like any other", () => {
    expect(prefixIs("015-x", "15")).toBe(true);
    expect(prefixIs("015-x", "015")).toBe(true);
    expect(prefixIs("010-x", "10")).toBe(true);
    expect(prefixIs("010-x", "100")).toBe(false);
    expect(prefixIs("010-x", "010-x")).toBe(false);
    expect(prefixIs(`${"9".repeat(400)}-x`, "9".repeat(400))).toBe(true);
  });

  it("looks an id up as a prefix in any spelling or as a whole name, and names a shared prefix's entries", () => {
    const names = ["010-a", "015-b", "015-c", "020-d"];
    const lookup = (id: string) => lookupId(names, String, id);
    for (const id of ["10", "010", "0010", "010-a"]) {
      expect(lookup(id)).toEqual({ kind: "one", entry: "010-a" });
    }
    expect(lookup("15")).toEqual({ kind: "many", names: ["015-b", "015-c"] });
    expect(lookup("015-c")).toEqual({ kind: "one", entry: "015-c" });
    expect(lookup("030")).toEqual({ kind: "none" });
    expect(lookup("010-")).toEqual({ kind: "none" });
  });

  it("takes a folder's finding stems from its body files alone", () => {
    expect(
      findingStems([
        "review.json",
        "findings/010-a.md",
        "findings/010-a.evidence.md",
        "findings/015-b.postable.md",
        "layers/010-a.md",
      ]),
    ).toEqual(["010-a"]);
  });
});
