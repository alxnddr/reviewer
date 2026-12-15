import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import { isTagName, readTag } from "../src/shared/document-components";
import { documentTags, parseDocument, rawTagOf } from "../src/shared/document";
import { FindingKeys, LayerKeys, OverviewKeys } from "../src/shared/review-files/keys";
import { commandsIn, REPO_ROOT, runCli } from "./fixtures";

const SKILL = readFileSync(join(REPO_ROOT, "skills", "present-review", "SKILL.md"), "utf8");

const helps = new Map<string, Promise<string>>();
function helpOf(verb: string): Promise<string> {
  let help = helps.get(verb);
  if (help === undefined) {
    help = runCli([...verb.split(" "), "--help"]).then((result) => {
      expect(result.code, `rvw ${verb} --help`).toBe(0);
      return result.stdout;
    });
    helps.set(verb, help);
  }
  return help;
}

const COMMANDS = commandsIn(SKILL);

const LOOP_VERBS = [
  "init",
  "diff",
  "add overview",
  "add finding",
  "add evidence",
  "add postable",
  "add layer",
  "check",
  "emit",
  "show",
  "brief",
  "carry",
];

const LOOP_FLAGS: readonly (readonly [string, string])[] = [
  ["add finding", "--evidence"],
  ["add finding", "--postable"],
  ["add finding", "--replace"],
  ["add layer", "--replace"],
  ["add layer", "--rest"],
  ["diff", "--at"],
];

const FRONT_MATTER_FIELDS = new Map<string, ZodType>(
  [OverviewKeys, LayerKeys, FindingKeys].flatMap((keys) => Object.entries(keys.shape)),
);

const KEY_SPANS = [...SKILL.matchAll(/`([a-z]+): ([^`]+)`/gu)].map((match) => ({
  key: match[1] ?? "",
  value: match[2] ?? "",
}));

const flagsIn = (text: string): string[] =>
  [...text.matchAll(/(?<![\w-])--[a-z][a-z-]*/gu)].map((match) => match[0]);

const WHOLE_TAGS = [...SKILL.matchAll(/`(<([A-Z][A-Za-z]*)\b[^`]*?(?:\/>|<\/\2>))`/gu)].map(
  (match) => match[1] ?? "",
);

describe("the present-review skill", () => {
  it("names only verbs rvw routes, with only the flags each one takes", async () => {
    expect(COMMANDS.length).toBeGreaterThan(0);
    for (const { verb, rest } of COMMANDS) {
      const help = await helpOf(verb);
      for (const flag of flagsIn(rest)) {
        expect(help, `rvw ${verb} ${flag}`).toContain(flag);
      }
    }
  });

  it("names no flag that no verb takes", async () => {
    const verbs = [...new Set(COMMANDS.map((command) => command.verb))];
    const all = (await Promise.all(verbs.map((verb) => helpOf(verb)))).join("\n");
    for (const flag of new Set(flagsIn(SKILL))) {
      expect(all, flag).toContain(flag);
    }
  });

  it("names only catalog tags, and writes each whole tag the way the gate reads it", () => {
    for (const match of SKILL.matchAll(/<([A-Z][A-Za-z]*)/gu)) {
      expect(isTagName(match[1] ?? ""), match[0]).toBe(true);
    }
    expect(WHOLE_TAGS.length).toBeGreaterThan(0);
    for (const source of WHOLE_TAGS) {
      const parsed = parseDocument(source);
      expect(parsed.ok, source).toBe(true);
      if (!parsed.ok) {
        continue;
      }
      const tags = documentTags(parsed.tree);
      expect(tags, source).toHaveLength(1);
      for (const tag of tags) {
        const reading = readTag(rawTagOf(tag));
        expect(reading.ok || reading.issue.kind === "placement", source).toBe(true);
      }
    }
  });
});

describe("the present-review skill teaches the review folder", () => {
  it("names every verb of the loop", () => {
    const named = new Set(COMMANDS.map((command) => command.verb));
    expect(LOOP_VERBS.filter((verb) => !named.has(verb))).toEqual([]);
  });

  it("shows each flag of the short loop on the verb that takes it", () => {
    const missing = LOOP_FLAGS.filter(
      ([verb, flag]) =>
        !COMMANDS.some((command) => command.verb === verb && flagsIn(command.rest).includes(flag)),
    );
    expect(missing).toEqual([]);
  });

  it("writes each front-matter key as the folder reader takes it", () => {
    expect(KEY_SPANS.length).toBeGreaterThan(0);
    for (const { key, value } of KEY_SPANS) {
      const field = FRONT_MATTER_FIELDS.get(key);
      expect(field, `${key}:`).toBeDefined();
      expect(field?.safeParse(value).success, `${key}: ${value}`).toBe(true);
    }
  });
});

describe("how the skill's commands are read", () => {
  it("reads a nested verb as two words, so its own flags are the ones checked", async () => {
    expect(commandsIn("`rvw add finding a.txt:1 -s minor --tag bug`")).toEqual([
      { verb: "add finding", rest: " a.txt:1 -s minor --tag bug" },
    ]);
    expect(commandsIn("`rvw check change.reviewer --coverage`")).toEqual([
      { verb: "check", rest: " change.reviewer --coverage" },
    ]);
    expect(commandsIn("`rvw carry old.reviewer --into .rvw/review` then `rvw brief 010`")).toEqual([
      { verb: "carry", rest: " old.reviewer --into .rvw/review" },
      { verb: "brief", rest: " 010" },
    ]);
    expect(await helpOf("add finding")).toContain("--severity");
    expect(await helpOf("carry")).toContain("--into");
  });
});
