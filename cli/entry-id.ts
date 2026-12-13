import { byNumberedName, lookupId } from "../src/shared/review-files/names";
import type { CliError } from "./errors";

// The id an agent types back — `rvw brief 15`, `rvw add evidence 015-halfway-finding`, `rvw add
// layer --after 010` — read one way (`lookupId`) and refused in one sentence, so a refusal from one
// verb tells the agent what every other verb will take. When a prefix names two files the sentence
// names both whole, because a whole name is the one form every verb accepts.

/** How many names a refusal lists before it stops: enough for a draft being written, short
 * enough that a review of sixty findings does not print sixty names to say one id is wrong. */
const LISTED_NAMES = 10;

/** The entry `id` names among `entries`, each named by `nameOf`, or the refusal: `what` is the
 * kind of entry (`finding`, `layer`) and `where` the review or draft looked in. */
export function entryById<T>(
  entries: readonly T[],
  nameOf: (entry: T) => string,
  id: string,
  what: "finding" | "layer",
  where: string,
): { ok: true; entry: T } | { ok: false; error: CliError } {
  const found = lookupId(entries, nameOf, id);
  switch (found.kind) {
    case "one":
      return { ok: true, entry: found.entry };
    case "none":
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
