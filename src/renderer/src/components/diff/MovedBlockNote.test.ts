import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// The moved note must never overflow its lane, and in split view that lane is a single column:
// 549 px at a 1440 px window, against the 577 px the row wants for a path of this repository's
// own length. It shipped overflowing: the trailing `N lines` count was cut off at the column
// divider (measured in the browser preview at `?state=moved`, `scrollWidth` 577/591 against
// `clientWidth` 549). Then, at the smallest window, the chip was squeezed to 19 px and its glyph
// and marker were drawn over the words beside it (measured, same scene, 800x500).
//
// The repair is a chain of Tailwind classes across the row, the chip and the path it hands to
// `ElidedPath`, and every link is load-bearing — drop one and the row silently goes back to
// overflowing, in split only, for long paths only. There is no DOM test environment here to
// catch that, and no type or lint rule can see a className, so the chain is asserted against the
// source the way `DiffView.test.ts` and `dom-ids.test.ts` assert their own.
//
// What each link buys, reading outside in:
//
//   1. `max-w-full` on the flex line. It is an `inline-flex`, so its width is shrink-to-fit
//      — min-content is allowed to exceed the lane, and without the cap the row simply
//      draws past the divider. `flex-wrap` lets a lane too narrow for the chip's room put the
//      chip, and the count, on the next line instead of squeezing it.
//   2. `min-w-0 shrink` on the chip. `buttonVariants`' base is `shrink-0`, and a flex item's
//      automatic minimum is its content, so the cap above has nothing to take: the chip has
//      to be told twice that it is the item that gives. `basis-[9rem]` is the room it asks for
//      before the row wraps, and `overflow-hidden` keeps what still does not fit inside it.
//   3. The path and the line spec go to `ElidedPath` together, which cuts the path (directory,
//      then name, each an `Elided`, which truncates) and never the line spec (`shrink-0`): an
//      ellipsis on the chip as a whole would eat the coordinate, which is the half a reader
//      standing in the diff cannot reconstruct.
//   4. `shrink-0` on the `N lines` count, which the first defect ate.

const source = readFileSync(join(__dirname, "MovedBlockNote.tsx"), "utf8");
const pathSource = readFileSync(join(__dirname, "..", "ElidedPath.tsx"), "utf8");
const elidedSource = readFileSync(join(__dirname, "..", "Elided.tsx"), "utf8");

/** Every class name a file's JSX writes in a `className` attribute, string literals inside a `cn`
 * call included, read off the TypeScript AST the way `main/window-security.test.ts` reads its
 * source: a class named only in a comment is not worn by anything, and a search of the text would
 * count it. */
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

/** The `className` of the element whose JSX opens the given tag, or the attribute that
 * immediately precedes the given marker. Each returns the class list, so the assertions
 * below read as the set of classes one element wears. */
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
    // The chip's className is the last one before its first child, the file glyph.
    const chip = classesBefore("<FileTypeIcon");
    expect(chip).toContain("min-w-0");
    expect(chip).toContain("shrink");
    // `shrink-0` is the base's; `inline-block` would take the chip out of flex layout and
    // leave `truncate` inside it with no box to act on.
    expect(chip).not.toContain("shrink-0");
    expect(chip).not.toContain("inline-block");
    // The room it asks for before the row wraps, and nothing of it drawn outside itself.
    expect(chip).toContain("basis-[9rem]");
    expect(chip).toContain("overflow-hidden");
  });

  it("cuts the path and nothing else", () => {
    expect(source).toContain("<ElidedPath path={other.file} marker={marker} />");
    // Inside, the directory and the name are the parts that truncate; the marker is not.
    expect(pathSource).toContain('<Elided text={dir} from="front"');
    expect(pathSource).toContain('<Elided text={name} from="end"');
    expect(classNamesIn("Elided.tsx", elidedSource)).toContain("truncate");
  });

  it("holds the line spec and the count at natural width", () => {
    // The two the first defect cut off. Neither may be the thing that shortens.
    const marker = pathSource.match(/<span className="(?<value>[^"]*)">\{marker\}/u);
    expect(marker, "ElidedPath draws the marker in a <span> of its own").not.toBeNull();
    const markerClasses = (marker?.groups?.value ?? "").split(/\s+/u);
    expect(markerClasses).toContain("shrink-0");
    expect(markerClasses).not.toContain("truncate");
    expect(classesOfSpanAround("slot\\.lines")).toContain("shrink-0");
  });

  it("keeps the whole path in the chip's accessible name", () => {
    // The path is the one part that can be visually incomplete, so the label — which is
    // what a screen reader announces and what the ellipsis is standing in for — must not
    // be built from anything the layout shortens.
    expect(source).toContain("aria-label={`Go to ${other.file}${marker}`}");
  });
});
