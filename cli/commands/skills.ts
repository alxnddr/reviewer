import { buildCommand } from "@stricli/core";
import { grammarCard } from "../grammar-card";
import { bundledSkillsRoot, findSkill, listSkills, type SkillSummary } from "../skills";
import { EXIT_READY, type LocalContext } from "../context";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type JsonFlags,
  type JsonLayout,
} from "../errors";

// `rvw skills [<name>]` — what reviews this toolchain can run. An agent landing in an
// unfamiliar repo asks the tool, not out-of-band prose. The listing is read from the bundled
// skills directory, so a future lens appears by shipping its directory. Naming one prints its
// path, which the agent then opens for the full instructions: the CLI enumerates and points,
// it never interprets or executes a skill.
//
// `--brief` is the exception that prints rather than points: the review folder's grammar on one
// screen (`cli/grammar-card.ts`), for an agent that knows the job and needs only the spelling. It
// is generated from the folder reader's own schemas, so it is part of the binary rather than a
// skill file that could fall behind it.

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

    const skill = findSkill(result.skills, name);
    if (skill === null) {
      // Not a review problem (exit 1) — there is no review here. The agent asked for a skill
      // that does not exist, so the command could not run: name the ones that do.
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

/** The listing on either channel. An empty skills directory prints an honest "no skills"
 * rather than silent success, so a broken bundle reads as broken. */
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
