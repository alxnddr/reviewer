import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as reladraw from "reladraw";
import { checkReladraw } from "../shared/reladraw";
import { componentCatalog, componentCatalogText } from "./review-components";
import { RELADRAW_GUIDE, RELADRAW_GUIDE_VERSION } from "./reladraw-guide";

// The cheat sheet cannot rot quietly (`reladraw-guide.ts`'s header): it names the reladraw it was
// written for, which must be the one installed, and every example in it is drawn by the gate's
// own check — crossings on, colours and links looked for — and must say nothing at all.

describe("the reladraw cheat sheet", () => {
  it("is written for the reladraw that is installed — a bump fails here until it is re-read", () => {
    const manifest: unknown = JSON.parse(
      readFileSync(
        fileURLToPath(new URL("../../node_modules/reladraw/package.json", import.meta.url)),
        "utf8",
      ),
    );
    expect(manifest).toMatchObject({ version: RELADRAW_GUIDE_VERSION });
  });

  it.each(
    RELADRAW_GUIDE.filter((section) => section.example !== null).map((section) => [
      section.title,
      section.example ?? "",
    ]),
  )("%s: its example draws with no finding", (_title, example) => {
    expect(checkReladraw(reladraw, example)).toEqual({ ok: true, findings: [] });
  });

  it("has an example in most sections, and fits on a screen", () => {
    const examples = RELADRAW_GUIDE.filter((section) => section.example !== null);
    expect(examples.length).toBeGreaterThanOrEqual(5);
    const text = componentCatalogText();
    const start = text.findIndex((line) => line.startsWith("reladraw on one screen"));
    const end = text.indexOf("Rules", start);
    expect(start).toBeGreaterThan(-1);
    // One screen of a tall terminal: the notes wrap, but the sheet is a page, not a manual.
    expect(end - start).toBeLessThan(80);
  });

  it("is printed by rvw components, and carried under --json", () => {
    const text = componentCatalogText().join("\n");
    for (const section of RELADRAW_GUIDE) {
      expect(text).toContain(section.title);
      for (const line of section.example?.split("\n") ?? []) {
        expect(text).toContain(line);
      }
    }
    expect(componentCatalog().reladraw).toEqual({
      version: RELADRAW_GUIDE_VERSION,
      sections: RELADRAW_GUIDE,
    });
  });
});
