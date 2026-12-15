import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(join(__dirname, "index.css"), "utf8");

function prefixedDeclarations(css: string): string[] {
  return [...css.matchAll(/(?:^|[;{])\s*(-(?:webkit|moz|ms|o)-[a-z-]+)\s*:/gu)].map(
    (match) => match[1] ?? "",
  );
}

const NO_STANDARD_TWIN = new Set(["-webkit-app-region"]);

describe("index.css", () => {
  // Lightning CSS merges a hand-written -webkit- twin into one declaration and can drop the
  // standard one (backdrop-filter shipped unblurred); declare standard properties only.
  it("hand-writes no vendor prefix that the build would collapse", () => {
    const offenders = prefixedDeclarations(CSS).filter(
      (property) => !NO_STANDARD_TWIN.has(property),
    );
    expect(offenders).toEqual([]);
  });
});
