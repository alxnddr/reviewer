import * as z from "zod";
import { describe, expect, it } from "vitest";
import { yamlLines } from "../src/shared/review-files/front-matter";
import { REVIEW_JSON } from "../src/shared/review-files/names";
import {
  FindingKeys,
  LayerKeys,
  OverviewKeys,
  readReviewFiles,
} from "../src/shared/review-files/read";
import { encodeText } from "../src/shared/review-files/text";
import { catalogEntryNames } from "../src/tools/review-components";
import { commandsIn, runCli } from "./fixtures";
import {
  CARD_FINDING,
  CARD_LAYER,
  grammarCard,
  PLAIN_EXAMPLES,
  QUOTE_FIRST,
  QUOTED_EXAMPLES,
} from "./grammar-card";

// `rvw skills --brief` and `rvw components <name>…`: the two short answers an agent mid-draft
// asks for instead of the guide and the whole catalog. The card is held to the code it describes:
// its examples are files the folder reader takes, every key and value of each front-matter schema
// is on it, and every command it names routes with the flags it gives.

const CARD = grammarCard().join("\n");

/** A draft's review.json, so the card's examples are read as a draft's files. */
const DRAFT_JSON = JSON.stringify({
  format: 2,
  repo: "/r",
  base: "main",
  head: "topic",
  pinned: { base: "a".repeat(40), head: "b".repeat(40) },
});

/** `title: <written>` as review.md's front matter, read by the folder reader: the title it reads,
 * or null when it refuses the file. */
function titleRead(written: string): string | null {
  const read = readReviewFiles(
    new Map([
      [REVIEW_JSON, encodeText(DRAFT_JSON)],
      ["review.md", encodeText(`---\ntitle: ${written}\n---\nBody\n`)],
    ]),
    "strict",
  );
  return read.ok ? (read.overview?.title ?? null) : null;
}

describe("rvw skills --brief", () => {
  it("prints the card, exit 0, and the same lines under --json", async () => {
    const text = await runCli(["skills", "--brief"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toBe(`${CARD}\n`);
    const json = await runCli(["skills", "--brief", "--json"]);
    expect(JSON.parse(json.stdout)).toEqual({ brief: grammarCard() });
    expect((await runCli(["skills", "present-review", "--brief"])).code).toBe(2);
  });

  it("shows examples the folder reader takes as they stand", () => {
    const read = readReviewFiles(
      new Map([
        [REVIEW_JSON, encodeText(DRAFT_JSON)],
        ["findings/030-empty-line-ends-header.md", encodeText(`${CARD_FINDING}\n`)],
        ["layers/010-the-parser.md", encodeText(`${CARD_LAYER}\n`)],
      ]),
      "strict",
    );
    expect(read.ok ? [] : read.problems).toEqual([]);
    expect(read.ok && read.layers[0]?.ranges).toEqual([
      {
        file: "src/parse.ts",
        side: "additions",
        startLine: 12,
        endLine: 60,
        note: "the loop: names, values # kept as written",
      },
      { file: "src/parse.ts", side: "deletions", startLine: 8, endLine: 9 },
      { file: "docs/format.md" },
    ]);
  });

  it("states the quoting rule the reader keeps: each quoted example reads as promised, and needed its quotes", () => {
    for (const { written, value } of QUOTED_EXAMPLES) {
      expect(CARD).toContain(written);
      expect(titleRead(written), written).toBe(value);
      expect(titleRead(value), value).not.toBe(value);
    }
    for (const value of PLAIN_EXAMPLES) {
      expect(CARD).toContain(value);
      expect(titleRead(value), value).toBe(value);
    }
  });

  it("names every trigger that needs quotes, and no plain value that does not", () => {
    const needQuotes = [
      ...QUOTE_FIRST.map((first) => `${first}x y`),
      "a: b",
      "a:\tb",
      "a #b",
      "a\t#b",
      "ends:",
      " lead",
      "trail ",
      "- a",
      "? a",
      ": a",
    ];
    for (const value of needQuotes) {
      expect(titleRead(value), value).not.toBe(value);
    }
    // The rule's edges: the same characters where it does not name them read as written.
    for (const value of ["a:b", "a#b", "x]", "x}", "-x", "?x", ":x", "x, y", "100%", "it's"]) {
      expect(titleRead(value), value).toBe(value);
    }
  });

  it("writes front matter, as rvw add does, that reads back as the value given, quoted where needed", () => {
    const values = [
      ...QUOTED_EXAMPLES.map((example) => example.value),
      ...PLAIN_EXAMPLES,
      ...QUOTE_FIRST.map((first) => `${first}x y`),
      "Parse: headers",
      "a #b",
      " lead",
      "trail ",
    ];
    for (const value of values) {
      const line = yamlLines([["title", value]])
        .replace(/^title: /u, "")
        .replace(/\n$/u, "");
      expect(titleRead(line), value).toBe(value);
    }
  });

  it("names every front-matter key and every value each one takes", () => {
    for (const keys of [OverviewKeys, LayerKeys, FindingKeys]) {
      const schema = z.toJSONSchema(keys, { io: "input" }) as {
        properties: Record<string, { enum?: string[] }>;
      };
      for (const [key, property] of Object.entries(schema.properties)) {
        expect(CARD, key).toMatch(new RegExp(`^ {4}${key} +(required|optional): `, "mu"));
        for (const value of property.enum ?? []) {
          expect(CARD, `${key}: ${value}`).toContain(value);
        }
      }
    }
  });

  it("names only commands rvw routes, with flags each one takes", async () => {
    const commands = commandsIn(CARD);
    expect(commands.map((command) => command.verb)).toContain("add finding");
    for (const { verb, rest } of commands) {
      const help = await runCli([...verb.split(" "), "--help"]);
      expect(help.code, `rvw ${verb}`).toBe(0);
      for (const flag of rest.matchAll(/(?<![\w-])--[a-z][a-z-]*/gu)) {
        expect(help.stdout, `rvw ${verb} ${flag[0]}`).toContain(flag[0]);
      }
    }
  });
});

describe("rvw components <name>…", () => {
  it("prints just the named entries, in any case, and where the rules are", async () => {
    const run = await runCli(["components", "Diff", "finding"]);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("<Diff>  block · self-closing");
    expect(run.stdout).toContain("<Finding>  block · self-closing");
    expect(run.stdout).not.toContain("<Callout>");
    expect(run.stdout).not.toContain("reladraw on one screen");
    expect(run.stdout).toContain("The rules every tag follows: rvw components, with no names.");
    const whole = await runCli(["components"]);
    expect(run.stdout.length).toBeLessThan(whole.stdout.length / 3);
  });

  it("prints a diagram fence by its language, reladraw with its cheat sheet", async () => {
    const run = await runCli(["components", "reladraw", "--json"]);
    expect(run.code).toBe(0);
    const doc = JSON.parse(run.stdout) as { components: unknown[]; fences: { language: string }[] };
    expect(doc.components).toEqual([]);
    expect(doc.fences.map((fence) => fence.language)).toEqual(["reladraw"]);
    expect((await runCli(["components", "reladraw"])).stdout).toContain("reladraw on one screen");
  });

  it("refuses a name the catalog does not have, exit 2, listing the ones it has", async () => {
    const run = await runCli(["components", "Diff", "Table"]);
    expect(run.code).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe(
      `no component named Table — the catalog has: ${catalogEntryNames().join(", ")}\n`,
    );
    const json = await runCli(["components", "Nope", "--json"]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: false,
      error: { code: "noSuchComponent" },
    });
  });
});
