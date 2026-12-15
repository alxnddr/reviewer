import { buildCommand } from "@stricli/core";
import {
  catalogEntryNames,
  catalogSelectionText,
  componentCatalog,
  componentCatalogText,
  selectCatalogEntries,
} from "../../src/tools/review-components";
import { EXIT_READY, type LocalContext } from "../context";
import { jsonLayout, PRETTY_FLAG, writeCannotRun, writeJson, type JsonFlags } from "../errors";

type ComponentsFlags = JsonFlags;

const built = buildCommand<ComponentsFlags, string[], LocalContext>({
  docs: {
    brief: "List the component tags the overview body and layer descriptions may carry",
    fullDescription: [
      "Prints the component catalog: each tag the app draws in an overview body or a layer",
      "description — where it may stand, what it holds, its attributes and an example — and the",
      "rules every tag follows. Generated from the catalog `rvw emit` and `rvw check` enforce, so",
      "what is listed is exactly what passes. Name tags or diagram fences (Diff, Finding, reladraw)",
      "to print just those entries. --json emits the same as one document. Exit 0; 2 for a name",
      "the catalog does not have.",
    ].join("\n"),
    customUsage: ["", "Diff Finding", "reladraw", "--json"],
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
    positional: {
      kind: "array",
      parameter: {
        brief: "A tag (Diff) or diagram fence (reladraw) to print alone; default the whole catalog",
        parse: String,
        placeholder: "name",
      },
    },
  },
  func(this: LocalContext, flags: ComponentsFlags, ...names: string[]): void {
    const layout = jsonLayout(flags);
    if (names.length > 0) {
      const selection = selectCatalogEntries(names);
      if (selection.unknown.length > 0) {
        writeCannotRun(this, layout, {
          code: "noSuchComponent",
          message: `no component named ${selection.unknown.join(", ")} — the catalog has: ${catalogEntryNames().join(", ")}`,
        });
        return;
      }
      if (layout === null) {
        for (const line of catalogSelectionText(selection)) {
          this.process.stdout.write(`${line}\n`);
        }
      } else {
        writeJson(this, { components: selection.components, fences: selection.fences }, layout);
      }
      this.process.exitCode = EXIT_READY;
      return;
    }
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

const NAMES_REQUIRED_SPELLING = "<name>...";

export const componentsCommand: typeof built = {
  ...built,
  // Stricli spells every array positional as required; this usage line says optional.
  formatUsageLine: (args) =>
    built.formatUsageLine(args).replace(NAMES_REQUIRED_SPELLING, `[${NAMES_REQUIRED_SPELLING}]`),
};
