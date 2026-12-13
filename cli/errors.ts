import { EXIT_CANNOT_RUN, type LocalContext } from "./context";
import { writeDeprecations, type Deprecation } from "./warnings";

// How the CLI reports the failures that are not review verdicts. Exit 1 is a *review* answer
// and every verb renders it in its own shape; exit 2 is "the shell could not run", and there is
// exactly one shape for that, here, so a caller reads one contract whichever verb produced it.
//
// The load-bearing part is the channel split. An agent that passed `--json` opted out of prose,
// so a cannot-run must reach it as `{"ok":false,"error":{"code","message"}}` on stdout rather
// than as a stderr line it would have to parse anyway; without `--json` it stays a plain stderr
// message. Same failure, same code, two renderings — the decision lives in `writeCannotRun` and
// nowhere else, so no verb can forget half of it.
//
// `writeJson` is the other half of that: the envelope and every verb's own `--json` document —
// an exit-1 verdict as much as a clean pass — are one wire format to the caller reading them, so
// they are written by the same line here rather than by eleven hand-rolled
// `JSON.stringify(x, null, 2)` calls that can each drift.

/** Why the shell could not run — a closed set, because an agent branching on a failure needs
 * the reason to be a token it can switch on rather than a sentence it has to match. Each code
 * names a distinct thing for the caller to *do*:
 *
 * - `badRef` — a `--base`/`--head` this repo cannot resolve: fix the revision.
 * - `noBase` — nothing to default `--base` to: pass one.
 * - `gitFailed` — git ran and refused (absent repo, oversized diff): fix the range or the cwd.
 * - `flagConflict` — two flags that ask for different outputs (`rvw diff --numbered --json`): drop one.
 * - `fileNotInDiff` — a `rvw diff --file` that names no file in the range: fix the path.
 * - `placeNotInDiff` — a `rvw diff --numbered --at` place no line of the diff is near (past the
 *   file's end, or far from every hunk): the sentence says which lines the hunks hold.
 * - `draftUnreadable` — the draft could not be read or is not a JSON object: fix the input.
 * - `draftEmpty` — the draft is well-formed and presents nothing: there is no review to show.
 * - `bodyUnreadable` — the `--body` file could not be read: fix the path.
 * - `bodyConflict` — `rvw emit --body` was given and the draft's overview has a body too: drop one.
 * - `badPullRequest` — a `--pr` that names no github.com pull request, or a bare number whose
 *   `origin` remote cannot say which repository it is in: pass the PR's URL or `owner/repo#n`.
 * - `badArtifactPath` — a path that names no review: not a `.reviewer` folder, a
 *   `.reviewer.zip`, a `.reviewer.json` or a draft folder, or one whose kind the disk disputes.
 * - `artifactUnreadable` — the review could not be read, or is past a size, count or depth cap.
 * - `noDraft` — no draft where rvw looked (`.rvw/review/` in the repo): run `rvw init`, or name
 *   a review.
 * - `twoDrafts` — `rvw emit` found a draft folder and a draft piped on stdin, and nothing said
 *   which: name the folder, or `--draft -` for stdin.
 * - `draftExists` — `rvw init` found a draft already: `--repin` to re-pin it, or remove it.
 * - `pinMoved` — a ref the draft pinned names another commit now: `rvw init --repin`.
 * - `outExists` — the destination is already there; a review is never replaced: pick another.
 * - `noSuchFinding` — no finding of the review or draft has the id given (`rvw brief`, `rvw add
 *   evidence|postable`): the sentence lists the ones it has.
 * - `sharedFindingId` — two finding files share the id given: name one whole, as the sentence does.
 * - `noReviewedHead` — `rvw carry` was given a review that records no reviewed commit (a draft,
 *   or one an older rvw wrote): there is nothing to carry its lines from.
 * - `writeFailed` — the gate passed but the bytes could not land.
 * - `notInstalled` — the app could not be launched (usually: it is not installed).
 * - `noSuchSkill` / `skillsUnreadable` — the bundled skills could not be named or listed.
 * - `noSuchComponent` — `rvw components` was asked for a name the catalog does not have.
 * - `textUnreadable` — `rvw add` takes a text on stdin and a terminal was there, or the read failed:
 *   pipe the file in (`< body.md`).
 * - `noSuchEntry` — `rvw add layer --after` named a layer id the draft does not have, or one two
 *   layers share: use a name it lists.
 * - `noRoom` — `rvw add` found no free id between two entries, and does not renumber: rename one.
 * - `diagramCheckUnavailable` — the review has a mermaid diagram and mermaid could not be loaded
 *   to check it: a broken install or bundle, so reinstall `rvw` (or rerun `bun run build:cli`).
 * - `internal` — the cores contradicted each other; a bug, reported rather than asserted away.
 */
export type CliErrorCode =
  | "badRef"
  | "noBase"
  | "gitFailed"
  | "flagConflict"
  | "fileNotInDiff"
  | "placeNotInDiff"
  | "draftUnreadable"
  | "draftEmpty"
  | "bodyUnreadable"
  | "bodyConflict"
  | "badPullRequest"
  | "badArtifactPath"
  | "artifactUnreadable"
  | "noDraft"
  | "twoDrafts"
  | "draftExists"
  | "pinMoved"
  | "outExists"
  | "noSuchFinding"
  | "sharedFindingId"
  | "noReviewedHead"
  | "writeFailed"
  | "notInstalled"
  | "noSuchSkill"
  | "skillsUnreadable"
  | "noSuchComponent"
  | "textUnreadable"
  | "noSuchEntry"
  | "noRoom"
  | "diagramCheckUnavailable"
  | "internal";

/** One cannot-run failure: the machine-readable reason and the human sentence. Carried as a
 * value rather than written straight to a stream so the git/range/draft helpers can hand a
 * typed failure back up and let the command body pick the channel. */
export type CliError = { readonly code: CliErrorCode; readonly message: string };

/** The `--json` failure document. `ok: false` sits at the top level, matching the success
 * shapes, so one field decides whether to read the rest. `warnings` carries the deprecated forms
 * the run used, present only when it used one (`Deprecation` says why a refused run says them). */
export type CliErrorEnvelope = {
  readonly ok: false;
  readonly error: CliError;
  readonly warnings?: readonly Deprecation[];
};

/** How a JSON document is laid out: on one line, or indented by two spaces. */
export type JsonLayout = "compact" | "pretty";

/** The two flags every verb with a JSON form declares, read only by `jsonLayout`. */
export type JsonFlags = { readonly json?: boolean; readonly pretty?: boolean };

/** `--pretty`, declared once so every verb offers it with the same words. Compact is the
 * default because the reader of `--json` is almost always an agent paying for each byte: the
 * indentation of `JSON.stringify(value, null, 2)` was 20–30% of most documents, and 45% of `rvw
 * diff --lines` (7.3 MB of spaces on a 404-file range). A human watching gets the indented form back by
 * asking for it.
 *
 * A separate boolean rather than `--json=pretty`, because Stricli can only give `--json` an
 * optional value through a parsed flag with `inferEmpty`, and such a flag takes the next bare
 * word as its value: `rvw check --json change.reviewer.json` would read the artifact path as
 * the layout and refuse it. Implies `--json`, the way `rvw diff --lines` does, so a lone
 * `--pretty` is never a flag that silently does nothing. */
export const PRETTY_FLAG = {
  kind: "boolean",
  brief: "Indent the JSON document for a human to read (implies --json)",
  optional: true,
} as const;

/** Whether the caller asked for JSON, and in which layout: null means prose. Every verb reads
 * its flags through this one function, so `--pretty` cannot imply `--json` in one verb and be
 * ignored in another. */
export function jsonLayout(flags: JsonFlags): JsonLayout | null {
  if (flags.pretty === true) {
    return "pretty";
  }
  return flags.json === true ? "compact" : null;
}

/** The CLI's one JSON rendering, on stdout with a trailing newline, so every document a caller
 * may pipe — a report, a resolved range, a skill, this module's error envelope — arrives in
 * the same shape for the same flags. */
export function writeJson(context: LocalContext, value: unknown, layout: JsonLayout): void {
  const text = layout === "pretty" ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  context.process.stdout.write(`${text}\n`);
}

/** Report a cannot-run on the channel the caller opted into, and set exit 2. The single
 * place the 2-with-a-reason contract is honored: every verb's exit-2 path routes through
 * here, so `--json` can never degrade to a bare stderr line. */
export function writeCannotRun(
  context: LocalContext,
  layout: JsonLayout | null,
  error: CliError,
  deprecations: readonly Deprecation[] = [],
): void {
  if (layout === null) {
    writeDeprecations(context, deprecations);
    context.process.stderr.write(`${error.message}\n`);
  } else {
    const envelope: CliErrorEnvelope = {
      ok: false,
      error,
      ...(deprecations.length === 0 ? {} : { warnings: deprecations }),
    };
    writeJson(context, envelope, layout);
  }
  context.process.exitCode = EXIT_CANNOT_RUN;
}
