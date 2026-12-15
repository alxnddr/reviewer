import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const source = readFileSync(join(__dirname, "MovedBlockNote.tsx"), "utf8");
const pathSource = readFileSync(join(__dirname, "..", "ElidedPath.tsx"), "utf8");
const elidedSource = readFileSync(join(__dirname, "..", "Elided.tsx"), "utf8");

function classNamesIn(file: string, text: string): string[] {
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names: string[] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node)) {
      names.push(...node.text.split(/\s+/u).filter((name) => name !== ""));
    }
    ts.forEachChild(node, collect);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxAttribute(node) && node.name.getText(tree) === "className") {
      if (node.initializer !== undefined) collect(node.initializer);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return names;
}

function classesBefore(marker: string): string[] {
  const at = source.indexOf(marker);
  expect(at, `${marker} is in the source`).toBeGreaterThan(-1);
  const attr = source.slice(0, at).match(/className="(?<value>[^"]*)"(?![\s\S]*className=")/u);
  return (attr?.groups?.value ?? "").split(/\s+/u);
}

function classesOfSpanAround(expression: string): string[] {
  const span = source.match(
    new RegExp(`<span className="(?<value>[^"]*)">\\s*\\{${expression}\\}`, "u"),
  );
  expect(span, `a <span> wraps ${expression}`).not.toBeNull();
  return (span?.groups?.value ?? "").split(/\s+/u);
}

describe("MovedBlockNote overflow chain", () => {
  it("caps the flex line at the lane, and lets it wrap", () => {
    const line = source.match(/<span className="(?<value>inline-flex[^"]*)">/u);
    expect(line).not.toBeNull();
    const classes = (line?.groups?.value ?? "").split(/\s+/u);
    expect(classes).toContain("max-w-full");
    expect(classes).toContain("flex-wrap");
  });

  it("makes the chip the flex item that gives", () => {
    const chip = classesBefore("<FileTypeIcon");
    expect(chip).toContain("min-w-0");
    expect(chip).toContain("shrink");
    expect(chip).not.toContain("shrink-0");
    expect(chip).not.toContain("inline-block");
    expect(chip).toContain("basis-[9rem]");
    expect(chip).toContain("overflow-hidden");
  });

  it("cuts the path and nothing else", () => {
    expect(source).toContain("<ElidedPath path={other.file} marker={marker} />");
    expect(pathSource).toContain('<Elided text={dir} from="front"');
    expect(pathSource).toContain('<Elided text={name} from="end"');
    expect(classNamesIn("Elided.tsx", elidedSource)).toContain("truncate");
  });

  it("holds the line spec and the count at natural width", () => {
    const marker = pathSource.match(/<span className="(?<value>[^"]*)">\{marker\}/u);
    expect(marker, "ElidedPath draws the marker in a <span> of its own").not.toBeNull();
    const markerClasses = (marker?.groups?.value ?? "").split(/\s+/u);
    expect(markerClasses).toContain("shrink-0");
    expect(markerClasses).not.toContain("truncate");
    expect(classesOfSpanAround("slot\\.lines")).toContain("shrink-0");
  });

  it("keeps the whole path in the chip's accessible name", () => {
    expect(source).toContain("aria-label={`Go to ${other.file}${marker}`}");
  });
});
