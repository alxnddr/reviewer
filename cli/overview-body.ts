import { readFileSync } from "node:fs";
import { errorMessage } from "../src/shared/errors";
import type { CliError } from "./errors";

// `--body <file>` on `rvw emit` and `rvw check`: the overview's body read from a markdown file
// rather than written as a JSON string. The body is the longest prose in a review and, with
// component tags in it, the most quote-dense: as a JSON string every newline is `\n` and every
// `"` an escape, and an agent writing it inside a heredoc spends its attention on escaping rather
// than on the review. A file is the body as it will be read, and a problem the gate finds in it
// is located by that file's own line and column — the locators are already relative to the
// field's string, which is now the file.
//
// The body is set on the overview *before* the schema sees it, so it is gated exactly as an
// inline one is, by the same parse — there is no second path through the gate. An overview the
// draft does not carry is created as `{ body }`, and the schema then asks for its `title` in its
// own words. What happens to a body already there depends on what is being read:
//
//   - a *draft* (`emit`) that carries one as well is refused, not overwritten: two bodies is one
//     stale draft, and silently keeping either would hide which;
//   - an *artifact* (`check`) always carries one — the schema requires it — so there `--body`
//     replaces it: the question asked is "would this artifact pass with that body instead".

/** The overview with its body set from `--body`, or why it cannot be. */
export type OverviewWithBody =
  | { readonly ok: true; readonly overview: unknown }
  | { readonly ok: false; readonly error: CliError };

/** What to do with a body the overview already has (see the header). */
export type ExistingBody = "refuse" | "replace";

/** Set `body` on an untrusted overview value. A value that is not an object (an array, a string)
 * is passed through untouched: the schema refuses it with its own locator, which says more than
 * this could. Pure, so the merge rule is tested without a file. */
export function withOverviewBody(
  overview: unknown,
  body: string,
  source: string,
  existing: ExistingBody,
): OverviewWithBody {
  if (overview === undefined) {
    return { ok: true, overview: { body } };
  }
  if (typeof overview !== "object" || overview === null || Array.isArray(overview)) {
    return { ok: true, overview };
  }
  if (existing === "refuse" && Object.hasOwn(overview, "body")) {
    return {
      ok: false,
      error: {
        code: "bodyConflict",
        message: `the overview already has a body, and --body ${source} gives another — drop one of them`,
      },
    };
  }
  return { ok: true, overview: { ...overview, body } };
}

/** The `--body` file's text, or why it could not be read. */
export function readBodyFile(
  path: string,
): { ok: true; body: string } | { ok: false; error: CliError } {
  try {
    return { ok: true, body: readFileSync(path, "utf8") };
  } catch (error) {
    return {
      ok: false,
      error: {
        code: "bodyUnreadable",
        message: `cannot read --body ${path}: ${errorMessage(error)}`,
      },
    };
  }
}
