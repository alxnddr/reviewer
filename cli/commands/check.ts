import { readFileSync } from "node:fs";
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
import { errorMessage } from "../../src/shared/errors";
import { parseJsonDocument } from "../../src/shared/review";
import { coverageSummaryLines } from "../coverage-report";
import { unknownArtifactKeys } from "../draft-keys";
import { artifactDiff } from "../git";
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
import { writeWarnings } from "../warnings";
import { diagramDeps, mentionsMermaid } from "../diagrams";
import { headFailureMessage, headFiles } from "../head-files";
import { readBodyFile, withOverviewBody } from "../overview-body";
import { overviewWordsLine, overviewWordsOf } from "../../src/tools/review-words";

// `rvw check <artifact>` — the one question an agent asks about a review it already has: does
// this open clean? It is the whole of the old `validate` (parse + placement, hard-fail) with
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
  | { readonly ok: false; readonly stage: "validate"; readonly problems: ValidationProblem[] }
  | { readonly ok: true; readonly stage: "validate"; readonly warnings: ValidationWarning[] }
  | {
      readonly ok: boolean;
      readonly stage: "coverage";
      readonly complete: boolean;
      readonly requireComplete: boolean;
      readonly coverage: CoverageReport;
      readonly warnings: ValidationWarning[];
    }
) & {
  /** Words of running prose in the overview body (`tools/review-words.ts`), 0 with no
   * overview; null when the file is not JSON, or its overview has no readable body. */
  readonly overviewWords: number | null;
};

export const checkCommand = buildCommand<CheckFlags, [string], LocalContext>({
  docs: {
    brief: "The pre-handoff gate: does this artifact open clean? (--coverage to also score it)",
    fullDescription: [
      "Runs the same parse and placement check the app anchors with, over one diff re-derived",
      "from the artifact's own branch (so the repo must be present; a rare embedded/frozen",
      "artifact supplies it directly). An anchor that does not place, a description link that",
      "does not resolve (a link to a file outside the diff, and a <Code>, are read at the review's",
      "head: the file must be there and the lines inside it), a component tag the app cannot draw",
      "(`rvw components` lists them), a ```mermaid or ```reladraw diagram that does not parse or",
      "draw, a key the review has no place for (the same rule `rvw emit` holds a draft to), or a",
      "range with no changes is a hard failure: exit 1, each problem with its exact locator.",
      "Advice — an overview body past its word budget, a reladraw layout finding — is a warning",
      "on a valid artifact and exits 0.",
      "Every run prints `overview prose: N words`: paragraphs, list items and callout text, not",
      "headings, tables, code or tag attributes (overviewWords under --json).",
      "--coverage adds which changed lines sit in no layer — a headline and a",
      "per-file rollup in text, the whole report under --json. A gap warns and still exits 0",
      "(and does not even warn when the review has no layers), unless --require-complete",
      "promotes it to exit 1. Exit 2 when the artifact cannot be read or its diff cannot be",
      "re-derived, when a file outside the diff it names cannot be read at its head, or when",
      "mermaid cannot be loaded to check a diagram.",
      "--body <file> checks it as if overview.body were that markdown file, in place of the body it",
      "carries; problems in it are located by the file's own lines. Nothing is written.",
    ].join("\n"),
    customUsage: [
      "change.reviewer.json",
      "change.reviewer.json --coverage",
      "change.reviewer.json --require-complete",
      "change.reviewer.json --json",
      "change.reviewer.json --body overview.md",
    ],
  },
  parameters: {
    flags: {
      body: {
        kind: "parsed",
        placeholder: "file",
        parse: String,
        brief: "Check as if overview.body were this markdown file",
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
        { brief: "Path to the .reviewer.json artifact", parse: String, placeholder: "artifact" },
      ],
    },
  },
  async func(this: LocalContext, flags: CheckFlags, artifact: string): Promise<void> {
    const layout = jsonLayout(flags);
    let bytes: string;
    try {
      bytes = readFileSync(artifact, "utf8");
    } catch (error) {
      writeCannotRun(this, layout, {
        code: "artifactUnreadable",
        message: `cannot read ${artifact}: ${errorMessage(error)}`,
      });
      return;
    }

    if (flags.body !== undefined) {
      const withBody = artifactWithBody(bytes, flags.body);
      if (!withBody.ok) {
        writeCannotRun(this, layout, withBody.error);
        return;
      }
      bytes = withBody.bytes;
    }

    const overviewWords = overviewWordsOf(jsonOrNull(bytes));
    const parsed = parseReviewArtifact(bytes);
    if (!parsed.ok) {
      writeValidationFailure(this, layout, artifact, parsed.problems, overviewWords);
      this.process.exitCode = EXIT_PROBLEMS;
      return;
    }

    // Keys need no diff, so they are refused here, beside the parse, before git is asked for
    // anything. The bytes parsed a moment ago, within the shared depth bound, so this
    // `JSON.parse` cannot throw and the key walk cannot run out of stack; the schema
    // has stripped the keys this looks for from `parsed.artifact`, which is why it reads them.
    const keyProblems = unknownArtifactKeys(JSON.parse(bytes) as Record<string, unknown>);
    if (keyProblems.length > 0) {
      writeValidationFailure(this, layout, artifact, keyProblems, overviewWords);
      this.process.exitCode = EXIT_PROBLEMS;
      return;
    }

    const capture = artifactDiff(this.env, parsed.artifact);
    if (!capture.ok) {
      // The diff could not be re-derived (repo/ref gone or oversized): neither stage ran, so
      // it is a shell-cannot-run (exit 2), not a review verdict.
      writeCannotRun(this, layout, { code: "gitFailed", message: capture.message });
      return;
    }

    // The diagram drawers the pure gate may not import (`cli/diagrams.ts`) and the head read it
    // may not make (`cli/head-files.ts`) — one table for both passes below, so each diagram is
    // drawn once and each file read once.
    const head = headFiles(
      this.env,
      parsed.artifact.repo,
      parsed.artifact.reviewedHead ?? parsed.artifact.head,
    );
    const placement = (diagrams: ValidationDeps): ValidationProblem[] =>
      validatePlacement(parsed.artifact, capture.patch, { ...diagrams, ...head.deps });
    const diagramChecks = await diagramDeps(
      placement,
      mentionsMermaid([parsed.artifact.overview, parsed.artifact.layers]),
    );
    if (!diagramChecks.ok) {
      writeCannotRun(this, layout, {
        code: "diagramCheckUnavailable",
        message: diagramChecks.message,
      });
      return;
    }
    const deps = { ...diagramChecks.deps, ...head.deps };
    const problems = validatePlacement(parsed.artifact, capture.patch, deps);
    // A read the gate could not make leaves its verdict incomplete either way, so it outranks
    // the verdict: exit 2, before any problem is reported as if it were the whole list.
    if (head.failures().length > 0) {
      writeCannotRun(this, layout, {
        code: "gitFailed",
        message: headFailureMessage(head.failures()),
      });
      return;
    }
    if (problems.length > 0) {
      writeValidationFailure(this, layout, artifact, problems, overviewWords);
      this.process.exitCode = EXIT_PROBLEMS;
      return;
    }

    const warnings = reviewWarnings(parsed.artifact, deps);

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
        writeWarnings(this, warnings);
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
    const coverage = coverageOfPatch(capture.patch, layerExtentsOf(parsed.artifact.layers));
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
      warnings,
      overviewWords,
    };

    if (layout === null) {
      writeCoverageOutcome(this, artifact, report, parsed.artifact.layers.length > 0);
    } else {
      writeJson(this, report, layout);
    }
    this.process.exitCode = ok ? EXIT_READY : EXIT_PROBLEMS;
  },
});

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

/** The hard-fail arm: each problem with its exact locator, so the agent edits the draft
 * rather than guessing. Structured on `--json` under the same `CheckReport` union. */
function writeValidationFailure(
  context: LocalContext,
  layout: JsonLayout | null,
  artifact: string,
  problems: ValidationProblem[],
  overviewWords: number | null,
): void {
  if (layout !== null) {
    const report: CheckReport = { ok: false, stage: "validate", problems, overviewWords };
    writeJson(context, report, layout);
    return;
  }
  writeWordsLine(context, overviewWords);
  context.process.stderr.write(`${artifact}: ${problems.length} problem(s) — not ready\n`);
  for (const problem of problems) {
    context.process.stderr.write(`  - ${describeProblem(problem)}\n`);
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
): void {
  context.process.stdout.write(`${artifact}: valid — every anchor places, every link resolves\n`);
  writeWordsLine(context, report.overviewWords);
  writeWarnings(context, report.warnings);
  for (const line of coverageSummaryLines(report.coverage)) {
    context.process.stdout.write(`${line}\n`);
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
