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

function literal(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

describe("index.css", () => {
  it("hand-writes no vendor prefix that the build would collapse", () => {
    const offenders = prefixedDeclarations(CSS).filter(
      (property) => !NO_STANDARD_TWIN.has(property),
    );
    expect(offenders).toEqual([]);
  });

  it("declares the glass blur on the standard property", () => {
    for (const value of [
      "blur(40px) saturate(190%)",
      "blur(30px) saturate(180%) brightness(1.6)",
    ]) {
      const declared = new RegExp(`(?:^|[;{\\s])backdrop-filter:\\s*${literal(value)};`, "mu");
      expect(CSS).toMatch(declared);
    }
  });
});
