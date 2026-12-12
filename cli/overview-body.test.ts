import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readBodyFile, withOverviewBody } from "./overview-body";

// The merge `--body` makes, without a range or a repo: what it does to each overview value a
// draft or an artifact can carry. The verbs' own runs are in `emit.test.ts`.

describe("withOverviewBody", () => {
  it("sets the body on an overview that has none, keeping its other keys", () => {
    expect(withOverviewBody({ title: "T", verdict: "ready" }, "Body.\n", "o.md", "refuse")).toEqual(
      { ok: true, overview: { title: "T", verdict: "ready", body: "Body.\n" } },
    );
  });

  it("creates an overview of the body alone, for the schema to ask for its title", () => {
    expect(withOverviewBody(undefined, "Body.", "o.md", "refuse")).toEqual({
      ok: true,
      overview: { body: "Body." },
    });
  });

  it("refuses a draft's second body, naming the file, and replaces an artifact's", () => {
    expect(withOverviewBody({ title: "T", body: "old" }, "new", "o.md", "refuse")).toEqual({
      ok: false,
      error: { code: "bodyConflict", message: expect.stringContaining("--body o.md") as unknown },
    });
    expect(withOverviewBody({ title: "T", body: "old" }, "new", "o.md", "replace")).toEqual({
      ok: true,
      overview: { title: "T", body: "new" },
    });
  });

  it("leaves an overview that is not an object to the schema", () => {
    for (const value of ["text", ["a"], null, 3]) {
      expect(withOverviewBody(value, "Body.", "o.md", "refuse")).toEqual({
        ok: true,
        overview: value,
      });
    }
  });
});

describe("readBodyFile", () => {
  it("reads the file as written, and says which file it could not read", () => {
    const file = join(mkdtempSync(join(tmpdir(), "rvw-body-")), "overview.md");
    writeFileSync(file, "Line one.\n\n<Callout tone='risk'>\nx\n</Callout>\n");
    expect(readBodyFile(file)).toEqual({
      ok: true,
      body: "Line one.\n\n<Callout tone='risk'>\nx\n</Callout>\n",
    });
    expect(readBodyFile(join(file, "missing.md"))).toMatchObject({
      ok: false,
      error: { code: "bodyUnreadable" },
    });
  });
});
