import { describeWarning, type ValidationWarning } from "../src/tools/review-validator";
import { STDIN_PEEK_MS, type LocalContext } from "./context";
import { locatedLine, locatedWarning, type FolderMap } from "./located";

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
      map === null ? describeWarning(warning) : locatedLine(locatedWarning(warning, map));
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

/** `rvw emit` found a draft folder and nothing named a draft, and stdin was a pipe still open and
 * silent when the bounded peek gave up (`peekStdin`'s `silent`). The folder was used; a JSON draft
 * that was on its way is dropped, and this is the one line that says so. It is not a refusal: an
 * agent's idle stdin looks exactly like this, and refusing it would fail every folder emit run
 * from such a shell. */
export type StdinIgnored = { readonly kind: "stdinIgnored"; readonly folder: string };

/** Something about the call rather than the review, said on every run whatever its outcome, before
 * anything else on stderr, or under `--json` as an entry of `warnings`. */
export type CallNotice = Deprecation | StdinIgnored;

export function describeNotice(notice: CallNotice): string {
  switch (notice.kind) {
    case "deprecated":
      return describeDeprecation(notice);
    case "stdinIgnored":
      return `stdin was open with nothing on it after ${STDIN_PEEK_MS}ms, so the draft folder at ${notice.folder} was used — to emit a JSON draft piped on stdin, pass --draft -`;
  }
}

export function writeNotices(context: LocalContext, notices: readonly CallNotice[]): void {
  for (const notice of notices) {
    context.process.stderr.write(`warning: ${describeNotice(notice)}\n`);
  }
}
