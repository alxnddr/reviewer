import { byNumberedName, lookupId } from "../src/shared/review-files/names";
import type { CliError } from "./errors";

const LISTED_NAMES = 10;

type EntryLookup<T> = {
  readonly nameOf: (entry: T) => string;
  readonly what: "finding" | "layer";
  readonly where: string;
  readonly unread?: readonly string[];
};

type EntryFound<T> = { ok: true; entry: T } | { ok: false; error: CliError };

export function draftEntryById(
  names: readonly string[],
  id: string,
  what: "finding" | "layer",
): EntryFound<string> {
  return entryById(names, id, { nameOf: String, what, where: "the draft" });
}

export function entryById<T>(
  entries: readonly T[],
  id: string,
  { nameOf, what, where, unread = [] }: EntryLookup<T>,
): EntryFound<T> {
  const found = lookupId(entries, nameOf, id);
  switch (found.kind) {
    case "one":
      return { ok: true, entry: found.entry };
    case "none": {
      const broken = lookupId(unread, String, id);
      if (broken.kind === "one") {
        return {
          ok: false,
          error: {
            code: what === "finding" ? "noSuchFinding" : "noSuchEntry",
            message: `${what} ${broken.entry} is in ${where} but does not read — rvw check says why`,
          },
        };
      }
      return {
        ok: false,
        error: {
          code: what === "finding" ? "noSuchFinding" : "noSuchEntry",
          message: `no ${what} ${id} in ${where} — ${known(
            entries.map((entry) => nameOf(entry)),
            what,
          )}`,
        },
      };
    }
    case "many":
      return {
        ok: false,
        error: {
          code: what === "finding" ? "sharedFindingId" : "noSuchEntry",
          message: `${id} names ${found.names.length} ${what}s (${found.names.join(", ")}) — name one whole, as ${found.names[0] ?? id}`,
        },
      };
  }
}

function known(names: readonly string[], what: string): string {
  if (names.length === 0) {
    return `there are no ${what}s yet`;
  }
  const sorted = names.toSorted(byNumberedName);
  const listed = sorted.slice(0, LISTED_NAMES).join(", ");
  const more = sorted.length > LISTED_NAMES ? `, and ${sorted.length - LISTED_NAMES} more` : "";
  return `the ${what}s are ${listed}${more}`;
}
