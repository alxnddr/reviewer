import { describeWarning, type ValidationWarning } from "../src/tools/review-validator";
import type { ReviewLeftOut } from "../src/shared/review-left-out";
import type { LocalContext } from "./context";
import { locatedLine, locatedWarning, type FolderMap } from "./located";
import { shownField } from "./shown-text";

// How `rvw` says a warning: advice about an artifact the gate has otherwise passed — an
// overview body past its word budget, and whatever a later check finds worth saying without
// refusing. One line each, on stderr, prefixed `warning:` the way `check`'s coverage gap is,
// so an agent reading the stream tells advice from the result at a glance. Never an exit code:
// the 0/1/2 contract is about whether the artifact opens clean, and a warning is by definition
// about one that does. Under `--json` the same list is a `warnings` field of the success
// document instead (each verb's own outcome type), so a caller that opted out of prose gets it
// as data. A review read from a folder says where each one sits (`cli/located.ts`), as its
// problems do.

export function writeWarnings(
  context: LocalContext,
  warnings: readonly ValidationWarning[],
  map: FolderMap | null = null,
): void {
  for (const warning of warnings) {
    const said =
      map === null
        ? shownField(describeWarning(warning))
        : locatedLine(locatedWarning(warning, map));
    context.process.stderr.write(`warning: ${said}\n`);
  }
}

/** A form `rvw` still reads or writes and no longer teaches: the folder replaced each one. Said as
 * a warning, so it never moves the exit code, and on every run that uses the form, refused or not —
 * unlike the gate's warnings, which wait for an otherwise clean artifact. A deprecation is about the
 * call, not the review: holding it back until the draft passes would tell an agent to change how
 * it works only after it has finished working that way, and it is one line above the problems, not
 * one more among them. */
export type Deprecation = {
  readonly kind: "deprecated";
  readonly use: "jsonOutput" | "jsonDraft" | "bodyFlag";
};

export function describeDeprecation(deprecation: Deprecation): string {
  switch (deprecation.use) {
    case "jsonOutput":
      return "a .reviewer.json is deprecated — rvw emit writes a .reviewer folder by default (--zip for one file to send), and Reviewer opens it the same way";
    case "jsonDraft":
      return "a JSON draft is deprecated — run rvw init and write the review as files under .rvw/review/, which rvw check and rvw emit read with no flags";
    case "bodyFlag":
      return "--body is deprecated — in a folder draft the overview body is review.md's text";
  }
}

/** Says each deprecation the call used, before anything else on stderr; under `--json` they are
 * entries of `warnings` instead. */
export function writeDeprecations(
  context: LocalContext,
  deprecations: readonly Deprecation[],
): void {
  for (const deprecation of deprecations) {
    context.process.stderr.write(`warning: ${describeDeprecation(deprecation)}\n`);
  }
}

/** What a tolerant read of a review left out, said on stderr by the verbs that read one as the app
 * opens it (`rvw unpack`, `show`, `brief`, `carry`); nothing when it left out nothing. Under `--json`
 * each verb reports the record as a `leftOut` field instead. */
export function writeLeftOut(context: LocalContext, leftOut: ReviewLeftOut | null): void {
  if (leftOut === null) {
    return;
  }
  const named = [...leftOut.fields, ...(leftOut.files ?? [])].map((name) => shownField(name));
  context.process.stderr.write(
    `warning: left out what this rvw does not read: ${named.join(", ") || `${leftOut.wholeFileRanges} whole-file range(s)`}\n`,
  );
}
