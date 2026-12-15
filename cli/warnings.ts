import { describeWarning } from "../src/tools/review-problem-text";
import type { ValidationWarning } from "../src/tools/review-problems";
import type { ReviewLeftOut } from "../src/shared/review-left-out";
import type { LocalContext } from "./context";
import { locatedLine, locatedWarning, type FolderMap } from "./located";
import { shownField } from "./shown-text";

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

export function writeLeftOut(context: LocalContext, leftOut: ReviewLeftOut | null): void {
  if (leftOut === null) {
    return;
  }
  const named = [...leftOut.fields, ...(leftOut.files ?? [])].map((name) => shownField(name));
  context.process.stderr.write(
    `warning: left out what this rvw does not read: ${named.join(", ") || `${leftOut.wholeFileRanges} whole-file range(s)`}\n`,
  );
}
