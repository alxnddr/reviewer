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
