import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { encodeText } from "../src/shared/review-files/text";
import { writeNewDraftFiles } from "./draft";

// `writeNewDraftFiles`, which `rvw carry --into` writes a set of findings through: all of them or
// none, never over a file already there. A temp folder stands in for a draft; nothing else of one
// is read.

function folder(): string {
  return mkdtempSync(join(tmpdir(), "rvw-draft-files-"));
}

const bytes = (text: string): Uint8Array => encodeText(text);

describe("writing new files into a draft", () => {
  it("writes every file when none is there", () => {
    const root = folder();
    const files = new Map([
      ["findings/010-a.md", bytes("a")],
      ["findings/010-a.evidence.md", bytes("e")],
    ]);
    expect(writeNewDraftFiles(root, files)).toEqual({ ok: true });
    expect(readdirSync(join(root, "findings")).toSorted()).toEqual([
      "010-a.evidence.md",
      "010-a.md",
    ]);
  });

  it("refuses the whole set before writing when one name is taken", () => {
    const root = folder();
    mkdirSync(join(root, "findings"));
    writeFileSync(join(root, "findings", "020-b.md"), "mine");
    const files = new Map([
      ["findings/010-a.md", bytes("a")],
      ["findings/020-b.md", bytes("b")],
    ]);
    const write = writeNewDraftFiles(root, files);
    expect(write).toEqual({
      ok: false,
      error: {
        code: "outExists",
        message: `findings/020-b.md already in the draft at ${root} — nothing written`,
      },
    });
    expect(readdirSync(join(root, "findings"))).toEqual(["020-b.md"]);
  });

  it("removes what it wrote when a write fails partway", () => {
    const root = folder();
    // A file where the second write needs a folder: mkdir fails after the first file is written.
    writeFileSync(join(root, "layers"), "not a folder");
    const files = new Map([
      ["findings/010-a.md", bytes("a")],
      ["layers/010-x.md", bytes("x")],
    ]);
    const write = writeNewDraftFiles(root, files);
    expect(write.ok).toBe(false);
    expect(!write.ok && write.error.message).toMatch(/— nothing written$/u);
    expect(readdirSync(join(root, "findings"))).toEqual([]);
  });
});
