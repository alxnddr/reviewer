import { buildCommand } from "@stricli/core";
import { validatePlacement } from "../../src/tools/review-validator";
import { reviewWarnings } from "../../src/tools/review-warnings";
import type {
  ValidationDeps,
  ValidationProblem,
  ValidationWarning,
} from "../../src/tools/review-problems";
import {
  coverageOfPatch,
  isFullyCovered,
  layerExtentsOf,
  type CoverageReport,
} from "../../src/tools/review-coverage";
import type { ReviewArtifact } from "../../src/shared/review";
import { emitReviewArtifact } from "../../src/tools/review-emit";
import { coverageSummaryLines, uncoveredRanges } from "../coverage-report";
import { pinnedPatch } from "../draft";
import { artifactDiff } from "../git";
import {
  locatedFileProblem,
  locatedLine,
  locatedProblems,
  type FolderMap,
  type LocatedProblem,
} from "../located";
import { chaptersOf } from "../scaffold";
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
import { writeWarnings } from "../warnings";
import { diagramDeps, mentionsMermaid } from "../diagrams";
import { headFailureMessage, headFiles } from "../head-files";
import { overviewWordsLine, overviewWordsOf } from "../../src/tools/review-words";

type CheckFlags = JsonFlags & {
  readonly coverage?: boolean;
  readonly requireComplete?: boolean;
};

export type CheckReport = (
  | {
      readonly ok: false;
      readonly stage: "validate";
      readonly problems: ValidationProblem[];
      readonly located: LocatedProblem[];
    }
  | { readonly ok: true; readonly stage: "validate"; readonly warnings: ValidationWarning[] }
  | {
      readonly ok: boolean;
      readonly stage: "coverage";
      readonly complete: boolean;
      readonly requireComplete: boolean;
      readonly coverage: CoverageReport;
      readonly uncoveredRanges: string[];
      readonly warnings: ValidationWarning[];
    }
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
  readonly overviewWords: number | null;
};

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
    let artifact = given;
    if (artifact === undefined) {
      const found = defaultReviewPath(this.env, this.cwd, undefined);
      if (!found.ok) {
        writeCannotRun(this, layout, found.error);
        return;
      }
      artifact = found.path;
    }
    const read = await readCliReview(this.cwd, artifact);
    if (read.kind === "cannotRun") {
      writeCannotRun(this, layout, read.error);
      return;
    }
    if (read.kind === "refused") {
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
    const checked =
      review.form === "draft" ? await checkDraft(this, review) : await checkSealed(this, review);
    if (review.form === "sealed" && review.digest === "differs") {
      this.process.stderr.write(
        `warning: ${artifact} was edited since rvw sealed it — its files are not the ones the gate passed\n`,
      );
    }
    if (checked.kind === "cannotRun") {
      writeCannotRun(this, layout, checked.error);
      return;
    }
    if (checked.kind === "problems") {
      writeValidationFailure(this, layout, artifact, checked);
      return;
    }
    if (checked.kind === "noOverview") {
      writeNoOverview(this, layout, artifact, checked);
      return;
    }
    const { overviewWords, warnings, map } = checked;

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

type Checked =
  | { readonly kind: "cannotRun"; readonly error: CliError }
  | ({ readonly kind: "problems" } & Failure)
  | {
      readonly kind: "clean";
      readonly artifact: ReviewArtifact;
      readonly patch: string;
      readonly warnings: ValidationWarning[];
      readonly overviewWords: number | null;
      readonly map: FolderMap;
      readonly chapters: ReviewArtifact["layers"];
    }
  | {
      readonly kind: "noOverview";
      readonly artifact: ReviewArtifact;
      readonly chapters: ReviewArtifact["layers"];
      readonly patch: string;
      readonly warnings: ValidationWarning[];
      readonly map: FolderMap;
    };

type Failure = {
  readonly problems: ValidationProblem[];
  readonly located: LocatedProblem[];
  readonly overviewWords: number | null;
};

async function checkSealed(context: LocalContext, review: SealedReview): Promise<Checked> {
  const { artifact } = review;
  return await place(context, artifact, overviewWordsOf({ overview: artifact.overview }), {
    locations: review.locations,
    comments: artifact.comments,
    layers: artifact.layers,
    overviewBody: artifact.overview?.body ?? null,
  });
}

async function place(
  context: LocalContext,
  artifact: ReviewArtifact,
  overviewWords: number | null,
  map: FolderMap,
): Promise<Checked> {
  const capture = artifactDiff(context.env, artifact);
  if (!capture.ok) {
    return { kind: "cannotRun", error: { code: "gitFailed", message: capture.message } };
  }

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
      located: locatedProblems(problems, map),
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

function writeWordsLine(context: LocalContext, words: number | null): void {
  if (words !== null) {
    context.process.stdout.write(`${overviewWordsLine(words)}\n`);
  }
}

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
      located,
      overviewWords,
    };
    writeJson(context, report, layout);
    return;
  }
  writeWordsLine(context, overviewWords);
  const lines = located.map((problem) => locatedLine(problem));
  context.process.stderr.write(`${artifact}: ${lines.length} problem(s) — not ready\n`);
  for (const line of lines) {
    context.process.stderr.write(`${line}\n`);
  }
}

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

function writeCoverageOutcome(
  context: LocalContext,
  artifact: string,
  report: Extract<CheckReport, { stage: "coverage" }>,
  hasLayers: boolean,
  map: FolderMap,
): void {
  context.process.stdout.write(`${artifact}: valid — every anchor places, every link resolves\n`);
  writeWordsLine(context, report.overviewWords);
  writeWarnings(context, report.warnings, map);
  for (const line of coverageSummaryLines(report.coverage)) {
    context.process.stdout.write(`${line}\n`);
  }
  if (report.uncoveredRanges.length > 0) {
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
