import { describeWarning, type ValidationWarning } from "../src/tools/review-validator";
import type { LocalContext } from "./context";

// How `rvw` says a warning: advice about an artifact the gate has otherwise passed — an
// overview body past its word budget, and whatever a later check finds worth saying without
// refusing. One line each, on stderr, prefixed `warning:` the way `check`'s coverage gap is,
// so an agent reading the stream tells advice from the result at a glance. Never an exit code:
// the 0/1/2 contract is about whether the artifact opens clean, and a warning is by definition
// about one that does. Under `--json` the same list is a `warnings` field of the success
// document instead (each verb's own outcome type), so a caller that opted out of prose gets it
// as data.

export function writeWarnings(context: LocalContext, warnings: readonly ValidationWarning[]): void {
  for (const warning of warnings) {
    context.process.stderr.write(`warning: ${describeWarning(warning)}\n`);
  }
}
