import { buildCommand } from "@stricli/core";
import { reviewArtifactJsonSchema, reviewFolderSchema } from "../../src/tools/review-schema";
import { EXIT_READY, type LocalContext } from "../context";
import { jsonLayout, PRETTY_FLAG, writeJson, type JsonFlags } from "../errors";

// `rvw schema` — the shape an agent authors against, derived from the same zod objects `rvw check`
// and the app read with, never hand-written (the hand-written copy is the one that drifts). By
// default the review folder: each file kind's JSON Schema (`review.json`, and each markdown file's
// front matter). `--artifact` prints the `.reviewer.json` artifact's instead: the deprecated form,
// which the app opens forever and `ReviewArtifact` still defines in memory, so a consumer of old
// files keeps its schema. A flag rather than a positional kind, because there are two documents and
// one is the default. Read-only and I/O-free apart from stdout, so it cannot fail: exit 0, always.

type SchemaFlags = JsonFlags & { readonly artifact?: boolean };

/** What text mode adds under the folder schema, for a human reading it. */
const FOLDER_NOTE = [
  "",
  "note: a file that satisfies these schemas is well-formed, not necessarily valid: whether a",
  "      place sits inside one hunk of the diff is `rvw check`'s to say. The layout, the place",
  "      syntax and when a value needs quotes: `rvw skills --brief`. What to write in each:",
  "      `rvw skills present-review` prints the authoring guide's path.",
];

/** The rules JSON Schema structurally cannot carry, restated where a human reading the text
 * output will see them. Not a substitute for the schema's own `description` (an agent
 * parsing `--json` reads that one); this is the same truth on the human channel. */
const ARTIFACT_NOTE = [
  "",
  "note: a document satisfying this schema is well-formed, not necessarily valid.",
  "      JSON Schema cannot express an anchor's ascending line range (endLine >= startLine",
  "      compares two sibling properties), nor whether an anchor places on a hunk of the",
  "      review's diff. `rvw check` enforces both.",
  "",
  "note: this is the deprecated .reviewer.json form. Reviewer opens it; rvw writes the review",
  "      folder by default (`rvw schema` without --artifact), and `rvw unpack` converts one.",
];

export const schemaCommand = buildCommand<SchemaFlags, [], LocalContext>({
  docs: {
    brief: "Print the review folder's JSON Schemas (--artifact: the .reviewer.json one)",
    fullDescription: [
      "Emits the JSON Schema of each file in a review folder (format 2) that holds structured",
      "data: review.json as rvw init and rvw emit write it, and the front matter of review.md, a",
      "layer and a finding. Each is derived from the zod object the folder reader parses that file",
      "with, so the shape you author against is the shape that is enforced. Front matter is YAML",
      "read under the failsafe schema, so every value is a string.",
      "--artifact emits the schema of the deprecated .reviewer.json artifact instead, derived from",
      "`ReviewArtifact`, which the app still opens. --json emits the document alone, on one line",
      "(--pretty indents it); text mode indents it and appends what JSON Schema cannot express.",
      "The layout and the place syntax are `rvw skills --brief`'s; what to write in each file is",
      "the authoring guide's, whose path `rvw skills present-review` prints. Exit 0.",
    ].join("\n"),
    customUsage: ["", "--json", "--artifact --json > reviewer.schema.json"],
  },
  parameters: {
    flags: {
      artifact: {
        kind: "boolean",
        brief: "Print the deprecated .reviewer.json artifact's schema instead",
        optional: true,
      },
      json: {
        kind: "boolean",
        brief: "Emit the schema document alone on stdout, with no trailing note",
        optional: true,
      },
      pretty: PRETTY_FLAG,
    },
    positional: { kind: "tuple", parameters: [] },
  },
  func(this: LocalContext, flags: SchemaFlags): void {
    const layout = jsonLayout(flags);
    const artifact = flags.artifact === true;
    // Text mode is the schema for a human to read, with notes under it, so it is indented.
    writeJson(
      this,
      artifact ? reviewArtifactJsonSchema() : reviewFolderSchema(),
      layout ?? "pretty",
    );
    if (layout === null) {
      for (const line of artifact ? ARTIFACT_NOTE : FOLDER_NOTE) {
        this.process.stdout.write(`${line}\n`);
      }
    }
    this.process.exitCode = EXIT_READY;
  },
});
