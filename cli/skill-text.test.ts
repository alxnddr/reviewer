import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isTagName, readTag } from "../src/shared/document-components";
import { documentTags, parseDocument, rawTagOf } from "../src/shared/document";
import { commandsIn, REPO_ROOT, runCli } from "./fixtures";

// The agent-facing skill (`skills/present-review/SKILL.md`) held to what it names. It is prose an
// agent follows literally and nobody proofreads, so a flag renamed in the CLI (the word-text
// option shipped as `--lines` after a draft called it `--text`) or a tag attribute the catalog
// refuses would reach the agent as an instruction that fails at run time — exactly the kind of
// drift the source can be asserted against. What is checked is what the skill *spells*: every
// `rvw <verb>` is a routed verb (two words for a nested one, `rvw add finding`), every `--flag` on such a command is one that verb's help lists,
// every other `--flag` is listed by some verb's help, every `<Tag` names a catalog tag, and every
// whole tag written in a code span reads clean through the catalog (`readTag`) but for where it
// stands, which a span alone cannot say. Whether the sentences around them are true stays prose.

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
