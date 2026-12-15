import { buildCommand } from "@stricli/core";
import type { ValidationProblem, ValidationWarning } from "../../src/tools/review-problems";
import {
  coverageOfPatch,
  isFullyCovered,
  layerExtentsOf,
  type CoverageReport,
} from "../../src/tools/review-coverage";
import { overviewWordsLine } from "../../src/tools/review-words";
import { checkReview, type CheckFailure, type Placed } from "../check-review";
import { EXIT_PROBLEMS, EXIT_READY, type LocalContext } from "../context";
import { coverageSummaryLines, uncoveredRanges } from "../coverage-report";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type CliError,
  type JsonFlags,
  type JsonLayout,
} from "../errors";
import { writeProblems, type LocatedProblem } from "../located";
import { NO_OVERVIEW_PROBLEM } from "../overview-text";
import { defaultReviewPath, readCliReview, refusedProblems } from "../review-source";
import { writeWarnings } from "../warnings";

type CheckFlags = JsonFlags & {
  readonly coverage?: boolean;
  readonly requireComplete?: boolean;
};

type CoverageStage = {
  readonly complete: boolean;
  readonly coverage: CoverageReport;
  readonly uncoveredRanges: string[];
  readonly warnings: ValidationWarning[];
};

export type CheckReport = (
  | {
      readonly ok: false;
      readonly stage: "validate";
      readonly problems: ValidationProblem[];
      readonly located: LocatedProblem[];
    }
  | { readonly ok: true; readonly stage: "validate"; readonly warnings: ValidationWarning[] }
  | ({
      readonly ok: boolean;
      readonly stage: "coverage";
      readonly requireComplete: boolean;
    } & CoverageStage)
  | ({
      readonly ok: false;
      readonly stage: "overview";
      readonly located: LocatedProblem[];
    } & CoverageStage)
) & {
  readonly overviewWords: number | null;
};

type Out = {
  readonly context: LocalContext;
  readonly layout: JsonLayout | null;
  readonly artifact: string;
};

const VALID = "valid — every anchor places, every link resolves";

export const checkCommand = buildCommand<CheckFlags, [string | undefined], LocalContext>({
  docs: {
    brief: "The pre-handoff gate: does this review open clean? (--coverage to also score it)",
    fullDescription: [
      "With no path, checks the draft at .rvw/review/ in the checkout (or the review folder you are",
      "standing in); with one, any review: a draft folder, a .reviewer folder or a .reviewer.zip.",
      "Runs the same parse and placement check the app anchors with, over the diff the",
      "review is read against: a draft's pinned commits (exit 2 when a ref has moved off its pin:",
      "rvw init --repin); a written review's head as it is now, as the app places it, or the diff it",
      "embeds. So the repo must be present unless the diff is embedded. A written review edited since",
      "rvw sealed it is checked as it stands, with a warning. An anchor that does not place, a",
      "description link that does not resolve (a link to a file outside the diff, and a <Code>, are",
      "read at the review's head: the file must be there and the lines inside it), a component tag",
      "the app cannot draw (`rvw components` lists them), a ```mermaid or ```reladraw diagram that",
      "does not parse or draw, a key or a file the review has no place for, or a range with no changes",
      "is a hard failure: exit 1. Problems are printed where they sit, one per line:",
      "<file>:<line>:<column> <kind> <what is wrong>.",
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
    ].join("\n"),
    customUsage: [
      "",
      "--coverage",
      "--require-complete --json",
      "change.reviewer",
      "change.reviewer.zip --coverage",
    ],
  },
  parameters: {
    flags: {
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
          brief: "The review: a draft folder, .reviewer or .reviewer.zip; default the draft",
          parse: String,
          placeholder: "review",
          optional: true,
        },
      ],
    },
  },
  async func(this: LocalContext, flags: CheckFlags, given: string | undefined): Promise<void> {
    const layout = jsonLayout(flags);
    const found =
      given === undefined
        ? defaultReviewPath(this.env, this.cwd, undefined)
        : { ok: true as const, path: given };
    if (!found.ok) {
      writeCannotRun(this, layout, found.error);
      return;
    }
    const out: Out = { context: this, layout, artifact: found.path };
    const read = await readCliReview(this.cwd, out.artifact);
    if (read.kind === "cannotRun") {
      writeCannotRun(this, layout, read.error);
      return;
    }
    if (read.kind === "refused") {
      writeValidationFailure(out, {
        problems: [],
        located: refusedProblems(read),
        overviewWords: null,
      });
      return;
    }
    const checked = await checkReview(this.env, read.review);
    if (read.review.form === "sealed" && read.review.digest === "differs") {
      this.process.stderr.write(
        `warning: ${out.artifact} was edited since rvw sealed it — its files are not the ones the gate passed\n`,
      );
    }
    switch (checked.kind) {
      case "cannotRun":
        writeCannotRun(this, layout, checked.error);
        return;
      case "problems":
        writeValidationFailure(out, checked);
        return;
      case "noOverview":
        writeNoOverview(out, checked);
        return;
      case "clean":
        writeClean(out, flags, checked);
    }
  },
});

function writeClean(
  out: Out,
  flags: CheckFlags,
  checked: Placed & { overviewWords: number | null },
): void {
  const { context, layout } = out;
  const { overviewWords, warnings } = checked;
  const requireComplete = flags.requireComplete === true;
  if (flags.coverage !== true && !requireComplete) {
    if (layout === null) {
      context.process.stdout.write(`${out.artifact}: ${VALID}\n`);
      writeWordsLine(context, overviewWords);
      writeWarnings(context, warnings, checked.map);
    } else {
      writeJson(context, { ok: true, stage: "validate", warnings, overviewWords }, layout);
    }
    context.process.exitCode = EXIT_READY;
    return;
  }
  const coverage = scoredCoverage(out, checked);
  if (coverage === null) {
    return;
  }
  const ok = coverage.complete || !requireComplete;
  const report = {
    ok,
    stage: "coverage",
    complete: coverage.complete,
    requireComplete,
    coverage: coverage.coverage,
    uncoveredRanges: coverage.uncoveredRanges,
    warnings: coverage.warnings,
    overviewWords,
  } as const;
  if (layout === null) {
    writeCoverageOutcome(out, report, checked);
  } else {
    writeJson(context, report, layout);
  }
  context.process.exitCode = ok ? EXIT_READY : EXIT_PROBLEMS;
}

function scoredCoverage(out: Out, placed: Placed): CoverageStage | null {
  const coverage = coverageOfPatch(placed.patch, layerExtentsOf(placed.chapters));
  if (!coverage.ok) {
    const error: CliError = {
      code: "internal",
      message: `${out.artifact}: placed but has no diff to score — this is a bug`,
    };
    writeCannotRun(out.context, out.layout, error);
    return null;
  }
  return {
    complete: isFullyCovered(coverage.report),
    coverage: coverage.report,
    uncoveredRanges: uncoveredRanges(coverage.report),
    warnings: placed.warnings,
  };
}

function writeWordsLine(context: LocalContext, words: number | null): void {
  if (words !== null) {
    context.process.stdout.write(`${overviewWordsLine(words)}\n`);
  }
}

function writeValidationFailure(out: Out, failure: CheckFailure): void {
  const { context, layout } = out;
  const { problems, located, overviewWords } = failure;
  context.process.exitCode = EXIT_PROBLEMS;
  if (layout !== null) {
    const report: CheckReport = { ok: false, stage: "validate", problems, located, overviewWords };
    writeJson(context, report, layout);
    return;
  }
  writeWordsLine(context, overviewWords);
  writeProblems(context, `${out.artifact}: ${located.length} problem(s) — not ready`, located);
}

function writeNoOverview(out: Out, placed: Placed): void {
  const { context, layout } = out;
  context.process.exitCode = EXIT_PROBLEMS;
  const coverage = scoredCoverage(out, placed);
  if (coverage === null) {
    return;
  }
  if (layout !== null) {
    const located = [NO_OVERVIEW_PROBLEM];
    const report: CheckReport = {
      ok: false,
      stage: "overview",
      located,
      ...coverage,
      overviewWords: null,
    };
    writeJson(context, report, layout);
    return;
  }
  writeProblems(context, `${out.artifact}: 1 problem(s) — not ready`, [NO_OVERVIEW_PROBLEM]);
  context.process.stdout.write(`${out.artifact}: everything else is ${VALID}\n`);
  writeWarnings(context, placed.warnings, placed.map);
  writeCoverageLines(context, coverage);
}

function writeCoverageLines(context: LocalContext, coverage: CoverageStage): void {
  const lines = coverageSummaryLines(coverage.coverage);
  if (coverage.uncoveredRanges.length > 0) {
    lines.push(
      "uncovered, as ranges to paste under a layer's `ranges: |`:",
      ...coverage.uncoveredRanges.map((range) => `  ${range}`),
    );
  }
  context.process.stdout.write(lines.map((line) => `${line}\n`).join(""));
}

function writeCoverageOutcome(
  out: Out,
  report: Extract<CheckReport, { stage: "coverage" }>,
  placed: Placed,
): void {
  const { context } = out;
  context.process.stdout.write(`${out.artifact}: ${VALID}\n`);
  writeWordsLine(context, report.overviewWords);
  writeWarnings(context, report.warnings, placed.map);
  writeCoverageLines(context, report);
  if (report.complete) {
    context.process.stdout.write("ready to hand over — valid and every changed line covered\n");
  } else if (report.requireComplete) {
    context.process.stderr.write(
      "incomplete: a coverable changed line is in no layer (--require-complete)\n",
    );
  } else if (placed.hasLayers) {
    context.process.stderr.write(
      "warning: a coverable changed line is in no layer — add a layer, or hand over deliberately\n",
    );
  }
}
