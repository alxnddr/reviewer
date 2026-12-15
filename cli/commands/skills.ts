import { buildCommand } from "@stricli/core";
import { grammarCard } from "../grammar-card";
import { bundledSkillsRoot, listSkills, type SkillSummary } from "../skills";
import { EXIT_READY, type LocalContext } from "../context";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type JsonFlags,
  type JsonLayout,
} from "../errors";

type SkillsFlags = JsonFlags & { readonly brief?: boolean };

export const skillsCommand = buildCommand<SkillsFlags, [string | undefined], LocalContext>({
  docs: {
    brief: "List the bundled review skills, or print one skill's path",
    fullDescription: [
      "With no argument, lists every bundled review skill with its description. With a skill",
      "name, prints that skill's absolute path so you can open its instructions. The listing is",
      "read from the skills directory shipped beside the CLI, not from the repo you are",
      "reviewing, so it is the same wherever you run it. --brief prints the review folder's grammar",
      "card instead: the layout, each file's front-matter keys and the values they take, the place",
      "syntax and the ranges: | block. Exit 0 on a listing, a found skill or the card; 2 when the",
      "skills directory cannot be read or no skill claims the name.",
    ].join("\n"),
    customUsage: ["", "--brief", "--json", "present-review", "present-review --json"],
  },
  parameters: {
    flags: {
      json: {
        kind: "boolean",
        brief: "Emit the structured SkillSummary list (or the named skill) as JSON on stdout",
        optional: true,
      },
      pretty: PRETTY_FLAG,
      brief: {
        kind: "boolean",
        brief: "Print the review folder's grammar on one screen: layout, keys, places, ranges",
        optional: true,
      },
    },
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "Name of one skill to locate",
          parse: String,
          optional: true,
          placeholder: "skill",
        },
      ],
    },
  },
  func(this: LocalContext, flags: SkillsFlags, name: string | undefined): void {
    const layout = jsonLayout(flags);
    if (flags.brief === true) {
      if (name !== undefined) {
        writeCannotRun(this, layout, {
          code: "flagConflict",
          message: `--brief prints the folder's grammar, not a skill — drop ${name} or --brief`,
        });
        return;
      }
      if (layout === null) {
        this.process.stdout.write(`${grammarCard().join("\n")}\n`);
      } else {
        writeJson(this, { brief: grammarCard() }, layout);
      }
      this.process.exitCode = EXIT_READY;
      return;
    }
    const root = bundledSkillsRoot();
    const result = listSkills(root);
    if (!result.ok) {
      writeCannotRun(this, layout, { code: "skillsUnreadable", message: result.message });
      return;
    }

    if (name === undefined) {
      writeListing(this, layout, result.skills);
      this.process.exitCode = EXIT_READY;
      return;
    }

    const skill = result.skills.find((each) => each.name === name);
    if (skill === undefined) {
      const known = result.skills.map((each) => each.name).join(", ");
      writeCannotRun(this, layout, {
        code: "noSuchSkill",
        message: `no skill named ${name}${known === "" ? "" : ` — try: ${known}`}`,
      });
      return;
    }

    if (layout === null) {
      this.process.stdout.write(`${skill.path}\n`);
    } else {
      writeJson(this, skill, layout);
    }
    this.process.exitCode = EXIT_READY;
  },
});

function writeListing(
  context: LocalContext,
  layout: JsonLayout | null,
  skills: readonly SkillSummary[],
): void {
  if (layout !== null) {
    writeJson(context, skills, layout);
    return;
  }
  if (skills.length === 0) {
    context.process.stdout.write("no review skills bundled\n");
    return;
  }
  for (const skill of skills) {
    context.process.stdout.write(`${skill.name}\n  ${skill.description}\n  ${skill.path}\n`);
  }
}
