import { buildCommand } from "@stricli/core";
import { reviewArtifactJsonSchema } from "../../src/tools/review-schema";
import { EXIT_READY, type LocalContext } from "../context";
import { jsonLayout, PRETTY_FLAG, writeJson, type JsonFlags } from "../errors";

// `rvw schema` — the artifact shape an agent authors against, derived from the same
// `ReviewArtifact` zod contract `rvw emit`/`rvw check` parse with, never hand-written (the
// hand-written copy is the one that drifts). Read-only and I/O-free apart from stdout, so it
// cannot fail: there is no input to reject and no file to read. Exit 0, always.

type SchemaFlags = JsonFlags;

/** The rules JSON Schema structurally cannot carry, restated where a human reading the text
 * output will see them. Not a substitute for the schema's own `description` (an agent
 * parsing `--json` reads that one); this is the same truth on the human channel. */
const ENFORCEMENT_NOTE = [
  "",
  "note: a document satisfying this schema is well-formed, not necessarily valid.",
  "      JSON Schema cannot express an anchor's ascending line range (endLine >= startLine",
  "      compares two sibling properties), nor whether an anchor places on a hunk of the",
  "      review's diff. `rvw emit` and `rvw check` enforce both.",
  "",
  "note: this is the finished artifact. A draft for `rvw emit` carries only overview,",
  "      comments and layers — emit fills in repo, base and head and refuses any other key.",
  "      The authoring guide: `rvw skills present-review` prints its path.",
  "",
  'note: a draft\'s layer range may also be just { "file": path } (a note allowed) — every',
  "      changed line of that file, both sides. This schema does not list that form because",
  "      the artifact never holds it: `rvw emit` expands it into one range per hunk per changed side.",
];

export const schemaCommand = buildCommand<SchemaFlags, [], LocalContext>({
  docs: {
    brief: "Print the .reviewer.json JSON Schema, derived from the enforced zod contract",
    fullDescription: [
      "Emits the JSON Schema for the review artifact, derived from the same `ReviewArtifact`",
      "zod schema the validator parses with, so the shape you author against is the shape that",
      "is enforced. --json emits the schema alone, on one line (pipe it to a file or a",
      "validator; --pretty indents it); text mode indents it and appends the rules JSON Schema",
      "cannot express. Exit 0.",
      "This is the shape of the finished artifact. A draft for `rvw emit` carries only",
      "overview, comments and layers; what to write in them is the authoring guide's —",
      "`rvw skills present-review` prints its path. One draft-only form is not in it: a layer",
      'range may be just { "file": path }, which emit expands into that file\'s hunks.',
    ].join("\n"),
    customUsage: ["", "--json", "--json > reviewer.schema.json", "--pretty"],
  },
  parameters: {
    flags: {
      json: {
        kind: "boolean",
        brief: "Emit the JSON Schema alone on stdout, with no trailing note",
        optional: true,
      },
      pretty: PRETTY_FLAG,
    },
    positional: { kind: "tuple", parameters: [] },
  },
  func(this: LocalContext, flags: SchemaFlags): void {
    const layout = jsonLayout(flags);
    // Text mode is the schema for a human to read, with notes under it, so it is indented.
    writeJson(this, reviewArtifactJsonSchema(), layout ?? "pretty");
    if (layout === null) {
      for (const line of ENFORCEMENT_NOTE) {
        this.process.stdout.write(`${line}\n`);
      }
    }
    this.process.exitCode = EXIT_READY;
  },
});
