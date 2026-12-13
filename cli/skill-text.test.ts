import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import { isTagName, readTag } from "../src/shared/document-components";
import { documentTags, parseDocument, rawTagOf } from "../src/shared/document";
import { FindingKeys, LayerKeys, OverviewKeys } from "../src/shared/review-files/read";
import { commandsIn, REPO_ROOT, runCli } from "./fixtures";

// The agent-facing skill (`skills/present-review/SKILL.md`) held to what it names. It is prose an
// agent follows literally and nobody proofreads, so a flag renamed in the CLI (the word-text
// option shipped as `--lines` after a draft called it `--text`) or a tag attribute the catalog
// refuses would reach the agent as an instruction that fails at run time — exactly the kind of
// drift the source can be asserted against. What is checked is what the skill *spells*: every
// `rvw <verb>` is a routed verb (two words for a nested one, `rvw add finding`), every `--flag` on such a command is one that verb's help lists,
// every other `--flag` is listed by some verb's help, every `<Tag` names a catalog tag, every whole
// tag written in a code span reads clean through the catalog (`readTag`) but for where it stands,
// which a span alone cannot say, and every front-matter `key: value` in a code span is one the
// folder reader takes. Whether the sentences around them are true stays prose.
//
// The skill teaches the folder loop and nothing else: the JSON draft is deprecated, and an agent
// follows the first form it is shown. So the test also holds that the skill names every verb of
// the loop, and that the JSON draft's spellings (`--draft`, `--body`, `--format json`, a
// `.reviewer.json`, a heredoc of JSON, the draft's keys) appear only under its one "Deprecated"
// heading.

const SKILL = readFileSync(join(REPO_ROOT, "skills", "present-review", "SKILL.md"), "utf8");

/** Each verb's `--help`, once per suite. A two-word verb (`add finding`) is asked as two words. */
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

/** The one section that may name the JSON draft: from its heading to the next `## ` or the end. */
const DEPRECATED_HEADING = "## Deprecated";

function outsideDeprecated(text: string): string {
  const start = text.indexOf(DEPRECATED_HEADING);
  if (start === -1) {
    return text;
  }
  const next = text.indexOf("\n## ", start + DEPRECATED_HEADING.length);
  return text.slice(0, start) + (next === -1 ? "" : text.slice(next));
}

/** What only the JSON draft is spelled with. */
const JSON_DRAFT_SPELLINGS = [
  "--draft",
  "--body",
  "--format",
  ".reviewer.json",
  "<<'JSON'",
  '"overview"',
  '"comments"',
  '"layers"',
  '"startLine"',
  '{ "file"',
];

/** The verbs of the loop the skill teaches, in order: start, read, write, gate, publish, address. */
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

/** The flags that make the loop short, each with the verb that must be shown taking it: a whole
 * finding in one call, editing by id, the remainder as a layer, the rows around one place. A skill
 * that stopped showing one would send the agent back to one text per call. */
const LOOP_FLAGS: readonly (readonly [string, string])[] = [
  ["add finding", "--evidence"],
  ["add finding", "--postable"],
  ["add finding", "--replace"],
  ["add layer", "--replace"],
  ["add layer", "--rest"],
  ["diff", "--at"],
];

/** Every front-matter key the folder reader takes, in any file, with the schema of its value. */
const FRONT_MATTER_FIELDS = new Map<string, ZodType>(
  [OverviewKeys, LayerKeys, FindingKeys].flatMap((keys) => Object.entries(keys.shape)),
);

/** Every code span that is one front-matter line, a key and its value: `skim: true`. (A bare
 * `key:` is too like a line prefix the CLI prints, `warning:`, to be read as one.) */
const KEY_SPANS = [...SKILL.matchAll(/`([a-z]+): ([^`]+)`/gu)].map((match) => ({
  key: match[1] ?? "",
  value: match[2] ?? "",
}));

const flagsIn = (text: string): string[] =>
  [...text.matchAll(/(?<![\w-])--[a-z][a-z-]*/gu)].map((match) => match[0]);

/** Every code span that is one whole tag — self-closing, or opened and closed with `…` between. */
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

  it("spells the JSON draft only under its Deprecated heading", () => {
    expect(SKILL).toContain(DEPRECATED_HEADING);
    const outside = outsideDeprecated(SKILL);
    expect(JSON_DRAFT_SPELLINGS.filter((spelling) => outside.includes(spelling))).toEqual([]);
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
  it("finds the JSON draft outside its section, and not inside it", () => {
    const text =
      "Write `rvw emit --draft d.json`.\n\n## Deprecated: JSON\n\n`--body` here.\n\n## Next\n";
    expect(outsideDeprecated(text)).toBe("Write `rvw emit --draft d.json`.\n\n\n## Next\n");
  });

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
