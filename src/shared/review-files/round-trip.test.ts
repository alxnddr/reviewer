import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { commentFingerprint } from "../fingerprint";
import { parseArtifactTolerantly, ReviewArtifact } from "../review";
import { digestInput } from "./digest";
import { EDGES_ARTIFACT, GENERATED_SEEDS, generatedArtifact } from "./fixtures";
import type { ReviewFiles } from "./names";
import { reviewFromFiles } from "./read";
import { filesOfArtifact } from "./write";

// The folder is a lossless store of a review: `reviewFromFiles(filesOfArtifact(a))` is `a`, every
// comment keeps its fingerprint, and `filesOfArtifact` gives the same bytes every time and again
// after a round trip. Held over every artifact the repository carries and over generated ones that
// reach every field of the schema and the edges each spelling has (a path holding `:` or ` | `, a
// note holding `: ` or ` #`, a text ending in a newline, nesting to the cap).
//
// The artifacts are `fixtures.ts`'s: a seeded generator and one artifact holding every edge.

const HERE = dirname(fileURLToPath(import.meta.url));
const GUIDED = resolve(HERE, "../../tools/guided-artifacts");

function roundTrip(artifact: ReviewArtifact): ReviewArtifact {
  const read = reviewFromFiles(filesOfArtifact(artifact), "strict");
  if (!read.ok) {
    throw new Error(`folder did not read back: ${JSON.stringify(read.problems, null, 2)}`);
  }
  return read.artifact;
}

function sameFiles(a: ReviewFiles, b: ReviewFiles): boolean {
  const others = [...b];
  return (
    a.size === b.size &&
    [...a].every(([name, bytes], index) => {
      const other = others[index];
      return other?.[0] === name && Buffer.from(other[1]).equals(Buffer.from(bytes));
    })
  );
}

function holdsRoundTrip(artifact: ReviewArtifact): void {
  const files = filesOfArtifact(artifact);
  const back = roundTrip(artifact);
  expect(back).toEqual(artifact);
  expect(back.comments.map((each) => commentFingerprint(each))).toEqual(
    artifact.comments.map((each) => commentFingerprint(each)),
  );
  expect(sameFiles(filesOfArtifact(artifact), files)).toBe(true);
  expect(sameFiles(filesOfArtifact(back), files)).toBe(true);
}

describe("a review folder round trip", () => {
  it.each(readdirSync(GUIDED).filter((name) => name.endsWith(".reviewer.json")))(
    "reads back the guided-build artifact %s as the tolerant JSON read left it",
    (name) => {
      const read = parseArtifactTolerantly(readFileSync(join(GUIDED, name), "utf8"));
      if (!read.ok) {
        throw new Error(`${name} must read: ${JSON.stringify(read.issues)}`);
      }
      holdsRoundTrip(read.artifact);
    },
  );

  it("reads back an artifact holding every edge by hand", () => {
    holdsRoundTrip(EDGES_ARTIFACT);
  });

  it("writes a note holding ': ' and ' #' into a ranges block verbatim", () => {
    const layer = new TextDecoder().decode(
      filesOfArtifact(EDGES_ARTIFACT).get("layers/010-true/index.md"),
    );
    expect(layer).toBe(
      [
        "---",
        "label: true",
        "summary: 2024",
        "ranges: |",
        "  scripts/lib/product.sh:1-161 | the registry: names, markers # kept",
        "  x:y/a | b:2@deletions | a | b: see c.ts:3-4",
        "---",
        "",
      ].join("\n"),
    );
  });

  it.each(GENERATED_SEEDS)("reads back generated artifact %i", (seed) => {
    holdsRoundTrip(generatedArtifact(seed));
  });
});

/** Every key path of a schema: `comments[].body`. A layer's children are layers, so the walk
 * stops at a schema it has seen and a value's children are walked as layers again. */
function schemaPaths(
  schema: z.core.$ZodType,
  prefix: string,
  seen: Set<z.core.$ZodType>,
  out: Set<string>,
): void {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault) {
    schemaPaths(schema.unwrap(), prefix, seen, out);
    return;
  }
  if (schema instanceof z.ZodArray) {
    schemaPaths(schema.element, `${prefix}[]`, seen, out);
    return;
  }
  if (!(schema instanceof z.ZodObject) || seen.has(schema)) {
    return;
  }
  seen.add(schema);
  for (const [key, child] of Object.entries(schema.shape)) {
    const keyPath = prefix === "" ? key : `${prefix}.${key}`;
    out.add(keyPath);
    if (key !== "children") {
      schemaPaths(child, keyPath, seen, out);
    }
  }
}

/** Every key path a value sets, children walked as the layers they are, stopping at `leaves`. */
function valuePaths(
  value: unknown,
  prefix: string,
  leaves: ReadonlySet<string>,
  out: Set<string>,
): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      valuePaths(item, `${prefix}[]`, leaves, out);
    }
    return;
  }
  if (typeof value !== "object" || value === null || leaves.has(prefix)) {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === "children") {
      if (Array.isArray(child) && child.length > 0) {
        out.add(`${prefix}.children`);
        valuePaths(child, prefix.slice(0, -2), leaves, out);
      }
      continue;
    }
    const keyPath = prefix === "" ? key : `${prefix}.${key}`;
    out.add(keyPath);
    valuePaths(child, keyPath, leaves, out);
  }
}

describe("schema coverage", () => {
  it("sets every key of the artifact schema in the artifacts the round trip holds, so a new field without a place in the folder fails there", () => {
    const schema = new Set<string>();
    schemaPaths(ReviewArtifact, "", new Set(), schema);
    const leaves = new Set(["pr"]);
    const covered = new Set<string>();
    for (const artifact of [
      EDGES_ARTIFACT,
      ...GENERATED_SEEDS.map((seed) => generatedArtifact(seed)),
    ]) {
      valuePaths(artifact, "", leaves, covered);
    }
    expect([...covered].toSorted()).toEqual([...schema].toSorted());
  });
});

describe("digestInput", () => {
  it("is the same for the same files whatever order the map holds them in", () => {
    const files = filesOfArtifact(EDGES_ARTIFACT);
    const reversed = new Map([...files].toReversed());
    expect(Buffer.from(digestInput(reversed)).equals(Buffer.from(digestInput(files)))).toBe(true);
  });

  it("leaves out review.json and the files Finder adds, and changes with any other byte", () => {
    const files = filesOfArtifact(EDGES_ARTIFACT);
    const withNoise = new Map([
      ...files,
      ["review.json", new Uint8Array([1])],
      [".DS_Store", new Uint8Array([2])],
      ["__MACOSX/._review.md", new Uint8Array([3])],
    ]);
    expect(Buffer.from(digestInput(withNoise)).equals(Buffer.from(digestInput(files)))).toBe(true);
    const edited = new Map([
      ...files,
      ["review.md", new TextEncoder().encode("---\ntitle: x\n---\ny\n")],
    ]);
    expect(Buffer.from(digestInput(edited)).equals(Buffer.from(digestInput(files)))).toBe(false);
  });

  it("spells each file as its path's length and bytes, then its content's", () => {
    const input = digestInput(
      new Map([
        ["b", new Uint8Array([9])],
        ["a", new Uint8Array([])],
      ]),
    );
    // "a" (empty), then "b" holding one byte: each length eight bytes, big-endian.
    expect([...input]).toEqual([
      0, 0, 0, 0, 0, 0, 0, 1, 0x61, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0x62, 0, 0, 0,
      0, 0, 0, 0, 1, 9,
    ]);
  });
});
