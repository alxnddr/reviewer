import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const VIEW = "DiffView.tsx";
const SLOT_DIR = "diff";

const sources = new Map<string, string>([
  [VIEW, readFileSync(join(__dirname, VIEW), "utf8")],
  ...readdirSync(join(__dirname, SLOT_DIR))
    .filter((name) => name.endsWith(".tsx"))
    .map((name): [string, string] => [
      `${SLOT_DIR}/${name}`,
      readFileSync(join(__dirname, SLOT_DIR, name), "utf8"),
    ]),
]);

const RENDER_PROP = /\brender[A-Z]\w*=\{(?<value>[^}\n]*)\}/gu;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/u;

const SLOT_COUNT = 5;

describe("DiffView render props", () => {
  it("passes every CodeView slot renderer by name, never as an inline arrow", () => {
    const view = sources.get(VIEW) ?? "";
    const props = [...view.matchAll(RENDER_PROP)].map((match) => match.groups?.value ?? "");
    expect(props).toHaveLength(SLOT_COUNT);
    expect(props.filter((value) => !IDENTIFIER.test(value))).toEqual([]);
  });

  it("does not mirror Pierre's line selection into React state", () => {
    const mirrors = [...sources]
      .filter(([, source]) => source.includes("onSelectedLinesChange"))
      .map(([name]) => name);
    expect(mirrors).toEqual([]);
  });

  it("reads the slot sources it asserts over", () => {
    expect([...sources.keys()]).toContain("diff/DiffGutterAdd.tsx");
  });
});
