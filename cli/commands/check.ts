import { buildCommand } from "@stricli/core";
import {
  describeProblem,
  parseReviewArtifact,
  reviewWarnings,
  validatePlacement,
  type ValidationDeps,
  type ValidationProblem,
  type ValidationWarning,
} from "../../src/tools/review-validator";
import {
  coverageOfPatch,
  isFullyCovered,
  layerExtentsOf,
  type CoverageReport,
} from "../../src/tools/review-coverage";
import { parseJsonDocument, type ReviewArtifact } from "../../src/shared/review";
import { emitReviewArtifact } from "../../src/tools/review-emit";
import { coverageSummaryLines, uncoveredRanges } from "../coverage-report";
import { pinnedPatch } from "../draft";
import { unknownArtifactKeys } from "../draft-keys";
import { artifactDiff } from "../git";
import {
  locatedFileProblem,
  locatedLine,
  locatedProblems,
  type FolderMap,
  type LocatedProblem,
} from "../located";
import { chaptersOf } from "../scaffold";
import { shownField } from "../shown-text";
import {
  defaultReviewPath,
  NO_OVERVIEW_PROBLEM,
  readCliReview,
  type DraftFolder,
  type SealedReview,
} from "../review-source";
import { EXIT_PROBLEMS, EXIT_READY, type LocalContext } from "../context";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type CliError,
  type JsonFlags,
  type JsonLayout,
} from "../errors";
import { writeDeprecations, writeWarnings, type Deprecation } from "../warnings";
import { diagramDeps, mentionsMermaid } from "../diagrams";
import { headFailureMessage, headFiles } from "../head-files";
import { readBodyFile, withOverviewBody } from "../overview-body";
import { overviewWordsLine, overviewWordsOf } from "../../src/tools/review-words";

// `rvw check [<review>]` — the one question an agent asks about a review it already has: does
// this open clean? With no path it is the draft the agent is writing (`.rvw/review/`, or the review
// folder it is standing in); with one, any form (`cli/review-source.ts`): a draft is gated exactly
// as `rvw emit` would gate it, held to its pins; a sealed folder or zip, and a `.reviewer.json`, are
// placed where the app places them (`artifactDiff`: at `head`, wherever the branch is now, or
// against the diff they embed — never at `reviewedHead`, which is provenance). A sealed review whose
// files no longer match its digest is checked as it stands, with one `warning:` line saying so. A
// folder's problems are printed where they sit (`cli/located.ts`); a JSON artifact's keep their
// JSON paths, as before.
// It is the whole of the old `validate` (parse + placement, hard-fail) with
// the old `coverage` folded in behind `--coverage`, over one diff re-derived from the
// artifact's own repo/refs — a rare embedded/frozen artifact supplies it directly.
//
// Two severities, kept distinct. A mis-anchor is a hard failure: an artifact whose anchors do
// not place cannot open clean. An uncovered changed line is at most a warning, because a strong
// review may deliberately skip trivia, and only `--require-complete` promotes it.
//
// Coverage is opt-in rather than default, and the warning is conditional, for the same reason:
// `layers` is optional now, so telling a comments-only review that "a coverable changed line is
// in no layer" is telling it off for a walkthrough it never claimed to write. A review with no
// layers has no coverage story to be incomplete about, so it is not given one.
//
// Validation also holds the authored parts to their keys, the same check `rvw emit` runs on a
// draft (`cli/draft-keys.ts`): a comment, range or overview key the review has no place for is
// dropped by the app on open, so the two verbs agree that a file carrying one is not ready —
// `emit` would never have written it. It is a check on the *file*, not on opening it: `rvw open`
// and the app still open such an artifact, minus the key.
//
// A warning (`reviewWarnings` — an overview past its word budget, a diagram finding) is reported
// on a valid artifact only, and never moves the exit code: it is advice about a review that opens
// clean, and beside a refusal it would only lengthen the list of things that must be fixed. The
// diagram drawers the gate needs are the CLI's to hand in (`cli/diagrams.ts`).
//
// So is the read of a file at the review's head (`cli/head-files.ts`), which a reference or a
// `<Code>` naming code outside the diff is checked against — at `reviewedHead` when the artifact
// records it, else at its `head`, the commit its lines were written against. Read lazily, so an
// embedded review that names nothing outside its diff still checks with no repository at all;
// one that does, where the head cannot be read, exits 2: the check could not be made, which is
// neither a pass nor the review's fault.
//
// `--body <file>` checks the artifact as if its overview's body were that markdown file — the
// merge `rvw emit --body` makes (`cli/overview-body.ts`), except that it replaces the body every
// artifact carries — so a rewritten body can be checked against a written review, located by the
// file's own lines, before it is emitted into a new one. Nothing is written.
//
// Every run that reads the artifact as JSON also prints how many words of running prose its
// overview has (`tools/review-words.ts`), refused or not — the same line `rvw emit` prints, so an
// author trimming an overview sees the number move without waiting for the warning;
// `overviewWords` on every arm of the `--json` report.
//
// Validation runs first and short-circuits: an artifact that does not parse, or whose anchors
// do not place, has nothing sound to measure, so it reports validation problems and no coverage
// — the shape `CheckReport` makes explicit. A diff that will not re-derive is a
// shell-cannot-run (exit 2). Placement's `missingPatch` already caught a diff-less range as a
// validation problem, so by the time coverage runs the universe is guaranteed present: the
// coverage guard below can only fire if the cores contradict each other, which is a bug, not a
// review outcome.

type CheckFlags = JsonFlags & {
  readonly body?: string;
  readonly coverage?: boolean;
  readonly requireComplete?: boolean;
};

/** The composite outcome. Modelled as a union on which stage decided it, so "refused by
 * validation" can never carry a coverage report it never computed, and a coverage verdict
 * always carries the report it was read from. The plain `stage: "validate"` pass is the
 * default run's answer: valid, and coverage was never asked for. `ok` is the exit-0 predicate
 * in every arm. */
export type CheckReport = (
  | {
      readonly ok: false;
      readonly stage: "validate";
      readonly problems: ValidationProblem[];
      /** For a folder: every problem where it sits, as the text form prints it — the gate's and
       * the format's own, which have no JSON path (`problems` is then the gate's alone). Absent
       * for a `.reviewer.json`. */
      readonly located?: LocatedProblem[];
    }
  | { readonly ok: true; readonly stage: "validate"; readonly warnings: ValidationWarning[] }
  | {
      readonly ok: boolean;
      readonly stage: "coverage";
      readonly complete: boolean;
      readonly requireComplete: boolean;
      readonly coverage: CoverageReport;
      /** The uncovered spans as `ranges: |` items to paste into a layer (`uncoveredRanges`). */
      readonly uncoveredRanges: string[];
      readonly warnings: ValidationWarning[];
    }
  /** A draft that passes everything but has no overview yet (review.md is still `rvw init`'s
   * placeholder): `located` holds that one problem, and coverage is reported whether asked for or
   * not, because the skill writes the overview last and an agent checks its layers before it. */
  | {
      readonly ok: false;
      readonly stage: "overview";
      readonly located: LocatedProblem[];
      readonly complete: boolean;
      readonly coverage: CoverageReport;
      readonly uncoveredRanges: string[];
      readonly warnings: ValidationWarning[];
    }
) & {
  /** Words of running prose in the overview body (`tools/review-words.ts`), 0 with no
   * overview; null when the file is not JSON, or its overview has no readable body. */
  readonly overviewWords: number | null;
};

export const checkCommand = buildCommand<CheckFlags, [string | undefined], LocalContext>({
  docs: {
    brief: "The pre-handoff gate: does this review open clean? (--coverage to also score it)",
    fullDescription: [
      "With no path, checks the draft at .rvw/review/ in the checkout (or the review folder you are",
      "standing in); with one, any review: a draft folder, a .reviewer folder, a .reviewer.zip or a",
      ".reviewer.json. Runs the same parse and placement check the app anchors with, over the diff the",
      "review is read against: a draft's pinned commits (exit 2 when a ref has moved off its pin:",
      "rvw init --repin); a written review's head as it is now, as the app places it, or the diff it",
      "embeds. So the repo must be present unless the diff is embedded. A written review edited since",
      "rvw sealed it is checked as it stands, with a warning. An anchor that does not place, a",
      "description link that does not resolve (a link to a file outside the diff, and a <Code>, are",
      "read at the review's head: the file must be there and the lines inside it), a component tag",
      "the app cannot draw (`rvw components` lists them), a ```mermaid or ```reladraw diagram that",
      "does not parse or draw, a key or a file the review has no place for, or a range with no changes",
      "is a hard failure: exit 1. A folder's problems are printed where they sit, one per line:",
      "<file>:<line>:<column> <kind> <what is wrong>; a .reviewer.json's by their JSON path.",
      "Advice — an overview body past its word budget, a reladraw layout finding — is a warning",
      "on a valid review and exits 0.",
      "Every run prints `overview prose: N words`: paragraphs, list items and callout text, not",
      "headings, tables, code or tag attributes (overviewWords under --json).",
      "--coverage adds which changed lines sit in no layer — a headline, a per-file rollup, and",
      "each uncovered span as a range to paste under a layer's `ranges: |` (src/x.ts:40-52,",
      "src/y.ts:7-9@deletions) in text; the whole report and uncoveredRanges under --json. A gap",
      "warns and still exits 0",
      "(and does not even warn when the review has no layers), unless --require-complete",
      "promotes it to exit 1. Exit 2 when the review cannot be read or its diff cannot be",
      "re-derived, when a file outside the diff it names cannot be read at its head, or when",
      "mermaid cannot be loaded to check a diagram.",
      "--body <file> (deprecated) checks a .reviewer.json as if overview.body were that markdown file;",
      "problems in it are located by the file's own lines. Nothing is written.",
    ].join("\n"),
    customUsage: [
      "",
      "--coverage",
      "--require-complete --json",
      "change.reviewer",
      "change.reviewer.zip --coverage",
      "change.reviewer.json",
    ],
  },
  parameters: {
    flags: {
      body: {
        kind: "parsed",
        placeholder: "file",
        parse: String,
        brief: "Deprecated: check a .reviewer.json as if overview.body were this markdown file",
        optional: true,
      },
      json: {
        kind: "boolean",
        brief: "Emit the structured CheckReport as JSON on stdout for an agent to parse",
        optional: true,
      },
      pretty: PRETTY_FLAG,
      coverage: {
        kind: "boolean",
        brief: "Also report which changed lines sit in no layer",
        optional: true,
      },
      requireComplete: {
        kind: "boolean",
        brief: "Promote a coverage gap from a warning to exit 1 (implies --coverage)",
        optional: true,
      },
    },
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief:
            "The review: a draft folder, .reviewer, .reviewer.zip or .reviewer.json; default the draft",
          parse: String,
          placeholder: "review",
          optional: true,
        },
      ],
    },
  },
  async func(this: LocalContext, flags: CheckFlags, given: string | undefined): Promise<void> {
    const layout = jsonLayout(flags);
    // Said on every run that used the form, refused or not (`Deprecation` says why).
    const deprecations: Deprecation[] =
      flags.body === undefined ? [] : [{ kind: "deprecated", use: "bodyFlag" }];
    let artifact = given;
    if (artifact === undefined) {
      const found = defaultReviewPath(this.env, this.cwd, undefined);
      if (!found.ok) {
        writeCannotRun(this, layout, found.error, deprecations);
        return;
      }
      artifact = found.path;
    }
    const read = await readCliReview(this.cwd, artifact);
    if (read.kind === "cannotRun") {
      writeCannotRun(this, layout, read.error, deprecations);
      return;
    }
    if (read.kind === "refused") {
      writeDeprecations(this, deprecations);
      writeValidationFailure(this, layout, artifact, {
        problems: [],
        located: [
          ...(read.overviewPending ? [NO_OVERVIEW_PROBLEM] : []),
          ...read.problems.map(locatedFileProblem),
          ...read.overviewProblems,
        ],
        overviewWords: null,
      });
      return;
    }
    const review = read.review;
    if (review.form !== "json" && flags.body !== undefined) {
      writeCannotRun(
        this,
        layout,
        {
          code: "flagConflict",
          message: "--body is for a .reviewer.json — a folder's overview body is review.md's text",
        },
        deprecations,
      );
      return;
    }
    let checked: Checked;
    if (review.form === "json") {
      checked = await checkJson(this, review.text, flags.body);
    } else if (review.form === "draft") {
      checked = await checkDraft(this, review);
    } else {
      checked = await checkSealed(this, review);
    }
    if (review.form === "sealed" && review.digest === "differs") {
      this.process.stderr.write(
        `warning: ${artifact} was edited since rvw sealed it — its files are not the ones the gate passed\n`,
      );
    }
    if (checked.kind === "cannotRun") {
      writeCannotRun(this, layout, checked.error, deprecations);
      return;
    }
    writeDeprecations(this, deprecations);
    if (checked.kind === "problems") {
      writeValidationFailure(this, layout, artifact, checked);
      return;
    }
    if (checked.kind === "noOverview") {
      writeNoOverview(this, layout, artifact, checked);
      return;
    }
    const { overviewWords, warnings, map } = checked;

    // `--require-complete` is a stronger statement of the same request, so asking for the gate
    // implies asking for the report — a caller should never have to pass both.
    const requireComplete = flags.requireComplete === true;
    if (flags.coverage !== true && !requireComplete) {
      const report: CheckReport = { ok: true, stage: "validate", warnings, overviewWords };
      if (layout === null) {
        this.process.stdout.write(
          `${artifact}: valid — every anchor places, every link resolves\n`,
        );
        writeWordsLine(this, overviewWords);
        writeWarnings(this, warnings, map);
      } else {
        writeJson(this, report, layout);
      }
      this.process.exitCode = EXIT_READY;
      return;
    }

    // Unreachable in practice: placement's `missingPatch` already caught a diff-less range as a
    // validation problem above, so coverage always has a universe here. Handled rather than
    // asserted away, because the alternative is a cast — and if the two cores ever disagree,
    // exit 2 says "could not run" instead of reporting a coverage number nobody computed.
    const coverage = coverageOfPatch(checked.patch, layerExtentsOf(checked.chapters));
    if (!coverage.ok) {
      writeCannotRun(this, layout, {
        code: "internal",
        message: `${artifact}: placed but has no diff to score — this is a bug`,
      });
      return;
    }

    const complete = isFullyCovered(coverage.report);
    const ok = complete || !requireComplete;
    const report: CheckReport = {
      ok,
      stage: "coverage",
      complete,
      requireComplete,
      coverage: coverage.report,
      uncoveredRanges: uncoveredRanges(coverage.report),
      warnings,
      overviewWords,
    };

    if (layout === null) {
      writeCoverageOutcome(this, artifact, report, checked.artifact.layers.length > 0, map);
    } else {
      writeJson(this, report, layout);
    }
    this.process.exitCode = ok ? EXIT_READY : EXIT_PROBLEMS;
  },
});

/** What one form's check came to: could not run, refused (with each problem located for a
 * folder), or clean, with what coverage and the warnings need. */
type Checked =
  | { readonly kind: "cannotRun"; readonly error: CliError }
  | ({ readonly kind: "problems" } & Failure)
  | {
      readonly kind: "clean";
      readonly artifact: ReviewArtifact;
      readonly patch: string;
      readonly warnings: ValidationWarning[];
      readonly overviewWords: number | null;
      readonly map: FolderMap | null;
      /** The layers coverage counts: a draft's without `rvw init`'s Unsorted scaffold
       * (`cli/scaffold.ts`), every layer of a written review. */
      readonly chapters: ReviewArtifact["layers"];
    }
  /** A draft clean but for its overview, not written yet. */
  | {
      readonly kind: "noOverview";
      readonly artifact: ReviewArtifact;
      readonly chapters: ReviewArtifact["layers"];
      readonly patch: string;
      readonly warnings: ValidationWarning[];
      readonly map: FolderMap;
    };

/** A refusal: the gate's problems, and for a folder each problem where it sits. */
type Failure = {
  readonly problems: ValidationProblem[];
  readonly located: LocatedProblem[] | null;
  readonly overviewWords: number | null;
};

/** A `.reviewer.json`, checked as it always was: parse, keys, then placement. */
async function checkJson(
  context: LocalContext,
  text: string,
  bodyPath: string | undefined,
): Promise<Checked> {
  let bytes = text;
  if (bodyPath !== undefined) {
    const withBody = artifactWithBody(bytes, bodyPath);
    if (!withBody.ok) {
      return { kind: "cannotRun", error: withBody.error };
    }
    bytes = withBody.bytes;
  }

  const overviewWords = overviewWordsOf(jsonOrNull(bytes));
  const parsed = parseReviewArtifact(bytes);
  if (!parsed.ok) {
    return { kind: "problems", problems: parsed.problems, located: null, overviewWords };
  }

  // Keys need no diff, so they are refused here, beside the parse, before git is asked for
  // anything. The bytes parsed a moment ago, within the shared depth bound, so this
  // `JSON.parse` cannot throw and the key walk cannot run out of stack; the schema
  // has stripped the keys this looks for from `parsed.artifact`, which is why it reads them.
  const keyProblems = unknownArtifactKeys(JSON.parse(bytes) as Record<string, unknown>);
  if (keyProblems.length > 0) {
    return { kind: "problems", problems: keyProblems, located: null, overviewWords };
  }
  return await place(context, parsed.artifact, overviewWords, null);
}

/** A sealed folder or zip: its artifact, placed, every problem located in its files. */
async function checkSealed(context: LocalContext, review: SealedReview): Promise<Checked> {
  const { artifact } = review;
  return await place(context, artifact, overviewWordsOf({ overview: artifact.overview }), {
    locations: review.locations,
    comments: artifact.comments,
    layers: artifact.layers,
    overviewBody: artifact.overview?.body ?? null,
  });
}

/** A finished artifact placed against the diff it was written against (`artifactDiff`). */
async function place(
  context: LocalContext,
  artifact: ReviewArtifact,
  overviewWords: number | null,
  map: FolderMap | null,
): Promise<Checked> {
  const capture = artifactDiff(context.env, artifact);
  if (!capture.ok) {
    // The diff could not be re-derived (repo/ref gone or oversized): neither stage ran, so
    // it is a shell-cannot-run (exit 2), not a review verdict.
    return { kind: "cannotRun", error: { code: "gitFailed", message: capture.message } };
  }

  // The diagram drawers the pure gate may not import (`cli/diagrams.ts`) and the head read it
  // may not make (`cli/head-files.ts`) — one table for both passes below, so each diagram is
  // drawn once and each file read once.
  const head = headFiles(context.env, artifact.repo, artifact.reviewedHead ?? artifact.head);
  const placement = (diagrams: ValidationDeps): ValidationProblem[] =>
    validatePlacement(artifact, capture.patch, { ...diagrams, ...head.deps });
  const diagramChecks = await diagramDeps(
    placement,
    mentionsMermaid([artifact.overview, artifact.layers]),
  );
  if (!diagramChecks.ok) {
    return {
      kind: "cannotRun",
      error: { code: "diagramCheckUnavailable", message: diagramChecks.message },
    };
  }
  const deps = { ...diagramChecks.deps, ...head.deps };
  const problems = validatePlacement(artifact, capture.patch, deps);
  // A read the gate could not make leaves its verdict incomplete either way, so it outranks
  // the verdict: exit 2, before any problem is reported as if it were the whole list.
  if (head.failures().length > 0) {
    return {
      kind: "cannotRun",
      error: { code: "gitFailed", message: headFailureMessage(head.failures()) },
    };
  }
  if (problems.length > 0) {
    return {
      kind: "problems",
      problems,
      located: map === null ? null : locatedProblems(problems, map),
      overviewWords,
    };
  }
  return {
    kind: "clean",
    artifact,
    patch: capture.patch,
    warnings: reviewWarnings(artifact, deps),
    overviewWords,
    map,
    chapters: artifact.layers,
  };
}

/** A draft, checked exactly as `rvw emit` would gate it — its pins held, whole-file ranges
 * expanded — and written nowhere. */
async function checkDraft(context: LocalContext, draft: DraftFolder): Promise<Checked> {
  const { reviewJson } = draft;
  const pins = pinnedPatch(context.env, reviewJson);
  if (!pins.ok) {
    return { kind: "cannotRun", error: pins.error };
  }
  const overview = draft.overview ?? undefined;
  const head = headFiles(context.env, reviewJson.repo, pins.head);
  const gate = (deps: ValidationDeps): ReturnType<typeof emitReviewArtifact> =>
    emitReviewArtifact({
      repo: reviewJson.repo,
      base: reviewJson.base,
      head: reviewJson.head,
      reviewedHead: pins.head,
      ...(reviewJson.pr === undefined ? {} : { pr: reviewJson.pr }),
      patch: pins.patch,
      comments: draft.comments,
      layers: draft.layers,
      overview,
      deps: { ...deps, ...head.deps },
    });
  const diagramChecks = await diagramDeps(gate, mentionsMermaid([overview, draft.layers]));
  if (!diagramChecks.ok) {
    return {
      kind: "cannotRun",
      error: { code: "diagramCheckUnavailable", message: diagramChecks.message },
    };
  }
  const result = gate(diagramChecks.deps);
  if (head.failures().length > 0) {
    return {
      kind: "cannotRun",
      error: { code: "gitFailed", message: headFailureMessage(head.failures()) },
    };
  }
  const map: FolderMap = {
    locations: draft.locations,
    comments: draft.comments,
    layers: draft.layers,
    overviewBody: overview?.body ?? null,
  };
  const overviewWords = overviewWordsOf({ overview });
  const pending = draft.overviewPending ? [NO_OVERVIEW_PROBLEM] : [];
  if (!result.ok) {
    return {
      kind: "problems",
      problems: result.problems,
      located: [...pending, ...locatedProblems(result.problems, map)],
      overviewWords,
    };
  }
  const chapters = chaptersOf(result.artifact.layers, draft.locations);
  if (draft.overviewPending) {
    return {
      kind: "noOverview",
      artifact: result.artifact,
      chapters,
      patch: pins.patch,
      warnings: result.warnings,
      map,
    };
  }
  return {
    kind: "clean",
    artifact: result.artifact,
    patch: pins.patch,
    warnings: result.warnings,
    overviewWords,
    map,
    chapters,
  };
}

/** The artifact's bytes with its overview's body set from `--body`. Bytes that are not a JSON
 * object, or nest deeper than any review, pass through untouched, for the parse below to refuse
 * in its own words — read through the shared bound (`parseJsonDocument`) because the merge writes
 * the document back with `JSON.stringify`, which recurses, and threw `RangeError` out of the
 * command on a file 100000 levels deep. */
function artifactWithBody(
  bytes: string,
  path: string,
): { ok: true; bytes: string } | { ok: false; error: CliError } {
  const body = readBodyFile(path);
  if (!body.ok) {
    return body;
  }
  const parsed = parseJsonDocument(bytes);
  if (!parsed.ok) {
    return { ok: true, bytes };
  }
  const json = parsed.document;
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return { ok: true, bytes };
  }
  const record = json as Record<string, unknown>;
  const merged = withOverviewBody(record["overview"], body.body, path, "replace");
  return merged.ok
    ? { ok: true, bytes: JSON.stringify({ ...record, overview: merged.overview }) }
    : merged;
}

/** The bytes as JSON, or null when they are not, or nest deeper than any review — the word
 * count's input, which must not throw on a file the parse below is about to refuse in its own
 * words. */
function jsonOrNull(bytes: string): unknown {
  const parsed = parseJsonDocument(bytes);
  return parsed.ok ? parsed.document : null;
}

/** The overview word line, when there is a body to count. */
function writeWordsLine(context: LocalContext, words: number | null): void {
  if (words !== null) {
    context.process.stdout.write(`${overviewWordsLine(words)}\n`);
  }
}

/** The hard-fail arm, exit 1: each problem with its exact locator, so the agent edits the draft
 * rather than guessing — a folder's as `<file>:<line>:<column> <kind> <message>`, a JSON
 * artifact's by its JSON path. Structured on `--json` under the same `CheckReport` union. */
function writeValidationFailure(
  context: LocalContext,
  layout: JsonLayout | null,
  artifact: string,
  failure: Failure,
): void {
  const { problems, located, overviewWords } = failure;
  context.process.exitCode = EXIT_PROBLEMS;
  if (layout !== null) {
    const report: CheckReport = {
      ok: false,
      stage: "validate",
      problems,
      ...(located === null ? {} : { located }),
      overviewWords,
    };
    writeJson(context, report, layout);
    return;
  }
  writeWordsLine(context, overviewWords);
  const lines =
    located === null
      ? problems.map((problem) => `  - ${shownField(describeProblem(problem))}`)
      : located.map((problem) => locatedLine(problem));
  context.process.stderr.write(`${artifact}: ${lines.length} problem(s) — not ready\n`);
  for (const line of lines) {
    context.process.stderr.write(`${line}\n`);
  }
}

/** A draft clean but for its overview: the one problem on stderr, exit 1, then the coverage report
 * as `--coverage` prints it, because that is what an agent writing layers checks for before the
 * overview exists. */
function writeNoOverview(
  context: LocalContext,
  layout: JsonLayout | null,
  artifact: string,
  checked: Extract<Checked, { kind: "noOverview" }>,
): void {
  context.process.exitCode = EXIT_PROBLEMS;
  const coverage = coverageOfPatch(checked.patch, layerExtentsOf(checked.chapters));
  if (!coverage.ok) {
    writeCannotRun(context, layout, {
      code: "internal",
      message: `${artifact}: placed but has no diff to score — this is a bug`,
    });
    return;
  }
  const report: CheckReport = {
    ok: false,
    stage: "overview",
    located: [NO_OVERVIEW_PROBLEM],
    complete: isFullyCovered(coverage.report),
    coverage: coverage.report,
    uncoveredRanges: uncoveredRanges(coverage.report),
    warnings: checked.warnings,
    overviewWords: null,
  };
  if (layout !== null) {
    writeJson(context, report, layout);
    return;
  }
  context.process.stderr.write(`${artifact}: 1 problem(s) — not ready\n`);
  context.process.stderr.write(`${locatedLine(NO_OVERVIEW_PROBLEM)}\n`);
  context.process.stdout.write(
    `${artifact}: everything else is valid — every anchor places, every link resolves\n`,
  );
  writeWarnings(context, checked.warnings, checked.map);
  for (const line of coverageSummaryLines(coverage.report)) {
    context.process.stdout.write(`${line}\n`);
  }
  if (report.uncoveredRanges.length > 0) {
    context.process.stdout.write("uncovered, as ranges to paste under a layer's `ranges: |`:\n");
    for (const range of report.uncoveredRanges) {
      context.process.stdout.write(`  ${range}\n`);
    }
  }
}

/** The coverage arm: the headline and the per-file rollup on stdout, then the one line that
 * says what the number means. `hasLayers` is why the last branch exists — a review that authored
 * no walkthrough is not incomplete, it is a different kind of review, and warning it about
 * uncovered lines would make the common case noisy for nothing. */
function writeCoverageOutcome(
  context: LocalContext,
  artifact: string,
  report: Extract<CheckReport, { stage: "coverage" }>,
  hasLayers: boolean,
  map: FolderMap | null,
): void {
  context.process.stdout.write(`${artifact}: valid — every anchor places, every link resolves\n`);
  writeWordsLine(context, report.overviewWords);
  writeWarnings(context, report.warnings, map);
  for (const line of coverageSummaryLines(report.coverage)) {
    context.process.stdout.write(`${line}\n`);
  }
  if (report.uncoveredRanges.length > 0) {
    // Indented as a `ranges: |` block's items are, so the lines paste under the key as they are.
    context.process.stdout.write("uncovered, as ranges to paste under a layer's `ranges: |`:\n");
    for (const range of report.uncoveredRanges) {
      context.process.stdout.write(`  ${range}\n`);
    }
  }

  if (report.complete) {
    context.process.stdout.write("ready to hand over — valid and every changed line covered\n");
    return;
  }
  if (report.requireComplete) {
    context.process.stderr.write(
      "incomplete: a coverable changed line is in no layer (--require-complete)\n",
    );
    return;
  }
  if (hasLayers) {
    context.process.stderr.write(
      "warning: a coverable changed line is in no layer — add a layer, or hand over deliberately\n",
    );
  }
}
