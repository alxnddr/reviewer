import { buildCommand } from "@stricli/core";
import { componentCatalog, componentCatalogText } from "../../src/tools/review-components";
import { EXIT_READY, type LocalContext } from "../context";
import { jsonLayout, PRETTY_FLAG, writeJson, type JsonFlags } from "../errors";

// `rvw components` — the tags an author may write in the overview body and layer descriptions,
// printed from the same catalog the gate checks them against and the app draws them from
// (`shared/document-components.ts`, via `tools/review-components.ts`). A verb of its own rather
// than a section of the skill: the catalog grows with the app, and the skill is read once and
// cached in an agent's context, where a list of tags would go stale against the binary that
// enforces it. Like `rvw schema`, read-only and I/O-free apart from stdout: nothing to reject,
// so it cannot fail. Exit 0, always.

type ComponentsFlags = JsonFlags;

export const componentsCommand = buildCommand<ComponentsFlags, [], LocalContext>({
  docs: {
    brief: "List the component tags the overview body and layer descriptions may carry",
    fullDescription: [
      "Prints the component catalog: each tag the app draws in an overview body or a layer",
      "description — where it may stand, what it holds, its attributes and an example — and the",
      "rules every tag follows. Generated from the catalog `rvw emit` and `rvw check` enforce, so",
      "what is listed is exactly what passes. --json emits the same as one document. Exit 0.",
    ].join("\n"),
    customUsage: ["", "--json"],
  },
  parameters: {
    flags: {
      json: {
        kind: "boolean",
        brief: "Emit the catalog as JSON on stdout",
        optional: true,
      },
      pretty: PRETTY_FLAG,
    },
    positional: { kind: "tuple", parameters: [] },
  },
  func(this: LocalContext, flags: ComponentsFlags): void {
    const layout = jsonLayout(flags);
    if (layout === null) {
      for (const line of componentCatalogText()) {
        this.process.stdout.write(`${line}\n`);
      }
    } else {
      writeJson(this, componentCatalog(), layout);
    }
    this.process.exitCode = EXIT_READY;
  },
});
