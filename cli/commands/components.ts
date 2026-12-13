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

// `rvw components` — the tags an author may write in the overview body and layer descriptions,
// printed from the same catalog the gate checks them against and the app draws them from
// (`shared/document-components.ts`, via `tools/review-components.ts`). A verb of its own rather
// than a section of the skill: the catalog grows with the app, and the skill is read once and
// cached in an agent's context, where a list of tags would go stale against the binary that
// enforces it. Like `rvw schema`, read-only and I/O-free apart from stdout.
//
// Named entries (`rvw components Diff Finding`) print just those, because the whole catalog is
// about 17 KB and an author mid-draft usually needs the attributes of one tag. A name the catalog
// does not have is exit 2 listing the ones it does: there is no review to have a problem with,
// and a partial answer would read as the whole of what was asked.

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

/** The variadic positional as Stricli spells it in a usage line. */
const NAMES_REQUIRED_SPELLING = "<name>...";

/** The command, with its usage line spelling the names as optional. Stricli writes every array
 * positional as `<name>...`, which reads as required even with no minimum, and the root help is
 * the line an agent reads to learn that `rvw components` alone prints the whole catalog.
 * `app.test.ts` holds the line, so a Stricli that spells it otherwise fails there. */
export const componentsCommand: typeof built = {
  ...built,
  formatUsageLine: (args) =>
    built.formatUsageLine(args).replace(NAMES_REQUIRED_SPELLING, `[${NAMES_REQUIRED_SPELLING}]`),
};
