import { buildCommand } from "@stricli/core";
import { reviewFolderSchema } from "../../src/tools/review-schema";
import { EXIT_READY, type LocalContext } from "../context";
import { jsonLayout, PRETTY_FLAG, writeJson, type JsonFlags } from "../errors";

// `rvw schema` — the shape an agent authors against, derived from the same zod objects `rvw check`
// and the app read with, never hand-written (the hand-written copy is the one that drifts): each
// file kind's JSON Schema in a review folder (`review.json`, and each markdown file's front
// matter). Read-only and I/O-free apart from stdout, so it cannot fail: exit 0, always.

/** What text mode adds under the folder schema, for a human reading it. */
const FOLDER_NOTE = [
  "",
  "note: a file that satisfies these schemas is well-formed, not necessarily valid: whether a",
  "      place sits inside one hunk of the diff is `rvw check`'s to say. The layout, the place",
  "      syntax and when a value needs quotes: `rvw skills --brief`. What to write in each:",
  "      `rvw skills present-review` prints the authoring guide's path.",
];

export const schemaCommand = buildCommand<JsonFlags, [], LocalContext>({
  docs: {
    brief: "Print the review folder's JSON Schemas",
    fullDescription: [
      "Emits the JSON Schema of each file in a review folder (format 2) that holds structured",
      "data: review.json as rvw init and rvw emit write it, and the front matter of review.md, a",
      "layer and a finding. Each is derived from the zod object the folder reader parses that file",
      "with, so the shape you author against is the shape that is enforced. Front matter is YAML",
      "read under the failsafe schema, so every value is a string.",
      "--json emits the document alone, on one line (--pretty indents it); text mode indents it and",
      "appends what JSON Schema cannot express.",
      "The layout and the place syntax are `rvw skills --brief`'s; what to write in each file is",
      "the authoring guide's, whose path `rvw skills present-review` prints. Exit 0.",
    ].join("\n"),
    customUsage: ["", "--json"],
  },
  parameters: {
    flags: {
      json: {
        kind: "boolean",
        brief: "Emit the schema document alone on stdout, with no trailing note",
        optional: true,
      },
      pretty: PRETTY_FLAG,
    },
    positional: { kind: "tuple", parameters: [] },
  },
  func(this: LocalContext, flags: JsonFlags): void {
    const layout = jsonLayout(flags);
    // Text mode is the schema for a human to read, with notes under it, so it is indented.
    writeJson(this, reviewFolderSchema(), layout ?? "pretty");
    if (layout === null) {
      for (const line of FOLDER_NOTE) {
        this.process.stdout.write(`${line}\n`);
      }
    }
    this.process.exitCode = EXIT_READY;
  },
});
