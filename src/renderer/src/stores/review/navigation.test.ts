import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// One rule about how the reader's location changes, held against the source as the backstop
// to the compiler.
//
// History is only as good as its coverage: every move that changes where the reader is has to
// record the place it leaves, or Back skips it. So the location fields — `surface`,
// `activeLayerId`, `history` (`slice.ts`'s `LocationKey`) — are written by two functions,
// `navigate` and `travelTo`, which mint a `Move`, and by `moveSlice`, which writes one. The
// compiler holds most of that: `setSlice` takes a `SliceWrite`, which has no location keys, and
// `moveSlice` takes only a `Move`, whose brand only `slice.ts` casts to. What it cannot see is a
// cast elsewhere, or a slice written through a bare `set({ sessions })` — both typecheck, both
// land the reader correctly, and neither records a step. So the spelling is asserted here.
//
// This replaced `doc-trip.test.ts`, which held the same kind of rule for the one field the
// overview's *trip* hung off (`overviewOpen: false` only through `leaveDoc`); `overviewOpen` is
// now `surface`, one of three pages, and the rules hold the same claim over it. A destination is
// built by `slice.ts`'s `toPage` and `toDiff`, so no other store module spells the key even to
// say where to go. The preview harness seeds open pages and is the one other file allowed to say
// so; the slice factory is where the defaults and the reseat live.

const RENDERER_ROOT = join(__dirname, "..", "..");

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...sourceFiles(path));
    } else if (/\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)) {
      found.push(path);
    }
  }
  return found;
}

/** The source with its comments taken out, so prose that names a field ("history: Back from the
 * file…") is not read as a write. Crude — a `//` inside a string would cut it short — and enough
 * for the store, which has no such string. */
function code(path: string): string {
  return readFileSync(path, "utf8")
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .replaceAll(/\/\/.*$/gmu, "");
}

function filesMatching(root: string, pattern: RegExp): string[] {
  return sourceFiles(root)
    .filter((path) => pattern.test(code(path)))
    .map((path) => relative(RENDERER_ROOT, path))
    .toSorted();
}

describe("the reader's location", () => {
  it("no store module but slice.ts and the factory names a location field as a key", () => {
    expect(
      filesMatching(join(RENDERER_ROOT, "stores"), /\b(?:surface|activeLayerId|history)\s*:/u),
    ).toEqual(["stores/review/slice-factory.ts", "stores/review/slice.ts"]);
  });

  it("putting the reader on a page by literal happens in slice.ts, the factory and the preview seeds", () => {
    expect(filesMatching(RENDERER_ROOT, /\bsurface:\s*"(?:summary|guide|diff)"/u)).toEqual([
      "dev/preview.ts",
      "stores/review/slice-factory.ts",
      "stores/review/slice.ts",
    ]);
  });

  it("only slice.ts mints a Move", () => {
    expect(filesMatching(RENDERER_ROOT, /\bas Move\b/u)).toEqual(["stores/review/slice.ts"]);
  });

  it("every store module that moves the reader does so through the one door", () => {
    // The floor under the rules above: they would also pass if the moves were deleted and the
    // fields never written at all.
    for (const file of ["stores/review/walkthrough.ts", "stores/review/progress.ts"]) {
      const source = code(join(RENDERER_ROOT, file));
      expect(source, file).toMatch(/moveSlice\(/u);
      expect(source, file).toMatch(/navigate\(slice, get\(\)\.herePlace\(slice\)/u);
    }
    expect(code(join(RENDERER_ROOT, "stores/review/history.ts"))).toMatch(/travelTo\(/u);
  });
});
