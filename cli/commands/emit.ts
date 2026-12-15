import { buildCommand } from "@stricli/core";
import { pullRequestUrl, type PullRequest } from "../../src/shared/pull-request";
import type { ReviewArtifact } from "../../src/shared/review";
import type { ReviewKind } from "../../src/shared/review-kind";
import {
  coverageOfPatch,
  layerExtentsOf,
  type CoverageReport,
} from "../../src/tools/review-coverage";
import { postableGap, postableGapLine, unlinkedPostableLine } from "../../src/tools/review-emit";
import { describeWarning } from "../../src/tools/review-problem-text";
import type { ValidationProblem, ValidationWarning } from "../../src/tools/review-problems";
import { overviewWordsLine } from "../../src/tools/review-words";
import { EXIT_PROBLEMS, EXIT_READY, type LocalContext } from "../context";
import {
  emitCoverageLines,
  emitCoverageSummary,
  type EmitCoverageSummary,
} from "../coverage-report";
import type { DiagramPreviewsOutcome } from "../diagrams";
import {
  emitDraft,
  previewsOf,
  type EmitFlags,
  type EmitWritten,
  type PreviewText,
  type Refusal,
} from "../emit-draft";
import { jsonLayout, PRETTY_FLAG, writeCannotRun, writeJson, type JsonLayout } from "../errors";
import { writeProblems, type LocatedProblem } from "../located";
import { writeWarnings } from "../warnings";

type EmitOutcome =
  | {
      readonly ok: true;
      readonly draft: string;
      readonly out: string | null;
      readonly kind: ReviewKind;
      readonly dryRun: boolean;
      readonly repo: string;
      readonly base: string;
      readonly head: string;
      readonly opened: boolean;
      readonly embedded: boolean;
      readonly pr: PullRequest | null;
      readonly withoutPostable: number | null;
      readonly postableWithoutPr: number | null;
      readonly coverage: EmitCoverageSummary | null;
      readonly warnings: readonly ValidationWarning[];
      readonly overviewWords: number;
      readonly diagrams: DiagramPreviewsOutcome | null;
    }
  | {
      readonly ok: false;
      readonly dryRun: boolean;
      readonly problems: readonly ValidationProblem[];
      readonly located: readonly LocatedProblem[];
      readonly overviewWords: number | null;
      readonly diagrams: DiagramPreviewsOutcome | null;
    };

export const emitCommand = buildCommand<EmitFlags, [string | undefined], LocalContext>({
  docs: {
    brief:
      "Present a review: gate the draft against its diff, write it, open it (--no-open to only write)",
    fullDescription: [
      "Reads the draft folder rvw init started (.rvw/review/ in the checkout, or the folder a path or",
      "--draft names), holds its refs to the commits review.json pins (exit 2 when one has moved: rvw",
      "init --repin), captures the range's byte-stable patch, and gates the review through the same",
      "pure validator the app anchors with — every anchor proven to place against that diff, every",
      "description link proven to resolve — before writing anything. A problem is printed where it",
      "sits: <file>:<line>:<column> <kind> <what is wrong>.",
      "On a clean pass it writes a refs-only review as a .reviewer folder in rvw's managed reviews dir",
      "(~/.rvw/reviews, or $RVW_HOME/reviews), sealed with the digest of its files, and hands it to the",
      "installed Reviewer; --no-open writes it and stops. --zip writes one .reviewer.zip file instead,",
      "to send. --out names the destination, and its suffix (.reviewer, .reviewer.zip) is the form; an",
      "existing destination is refused, never replaced. --embed-patch carries the diff inside the",
      "review so it opens on a machine without the repo (CI, a remote box); the app still reads from",
      "the checkout wherever it has one.",
      "--pr records the pull request the review is of — its URL, owner/repo#123, or its number, whose",
      "owner/repo come from the origin remote — replacing the one rvw init --pr recorded. Nothing is",
      "looked up online. In a fork workflow (origin is your fork) pass owner/repo#123 or the URL.",
      "The overview body and layer descriptions may carry component tags — `rvw components` lists",
      "them; one the app cannot draw is refused like a dead link, and so is a ```mermaid or",
      "```reladraw diagram that does not parse or draw. A link to a file outside the diff, and a",
      "<Code> excerpt, are read at the head: the file must be there, the lines inside it.",
      "A layer range may name a whole file (a bare path in ranges:): emit expands it into one range per",
      "hunk per changed side; a file not in the diff, or one with no lines in it (a binary), is refused.",
      "With layers, a clean write also reports which changed lines no layer covers. Warnings never",
      "refuse. Every run prints `overview prose: N words` — paragraphs, list items and callout text;",
      "past 400 is a warning, a default a prompt may exceed.",
      "--dry-run does all of it and writes nothing and opens nothing (only the previews --diagrams asks",
      "for) — the exit code is the one the real emit would give — so iterate with it, or with rvw check.",
      "--diagrams <dir> writes each reladraw diagram as <field>.<n>.light.svg and .dark.svg, drawn in",
      "the app's palettes, and prints its findings — refused or not; it never changes the exit code.",
      "A relative <dir> is under the cwd, usually the checkout under review: name one outside it, or the",
      "SVGs are left untracked in that tree (and a Review Pull Request… worktree holding them is dirty).",
      "Exit 0 when written (even if the launch failed — the review is real either way); 1 when the",
      "gate refused, nothing written and each problem located; 2 when the shell could not run, or",
      "when mermaid cannot be loaded to check a diagram.",
      "What to write in the draft: `rvw skills present-review` prints the authoring guide's path.",
    ].join("\n"),
    customUsage: [
      "",
      "--dry-run",
      "--zip",
      "--pr https://github.com/owner/repo/pull/123",
      "--embed-patch --no-open --out review.reviewer.zip",
      "path/to/draft --json",
      "--dry-run --diagrams /tmp/rvw-diagrams",
    ],
  },
  parameters: {
    flags: {
      repo: {
        kind: "parsed",
        placeholder: "path",
        parse: String,
        brief:
          "The git repo whose .rvw/review/ draft to read; default the cwd's work-tree toplevel",
        optional: true,
      },
      draft: {
        kind: "parsed",
        placeholder: "path",
        parse: String,
        brief: "The draft folder; default .rvw/review/ in the checkout",
        optional: true,
      },
      out: {
        kind: "parsed",
        placeholder: "path",
        parse: String,
        brief:
          "Where to write the review, ending .reviewer or .reviewer.zip; default ~/.rvw/reviews/<derived>",
        optional: true,
      },
      format: {
        kind: "enum",
        values: ["folder", "zip"],
        brief: "The form to write in the managed dir: folder (default) or zip",
        optional: true,
      },
      zip: {
        kind: "boolean",
        brief: "Write one .reviewer.zip file instead of a folder (the same as --format zip)",
        optional: true,
      },
      open: {
        kind: "boolean",
        brief: "Open the written review in Reviewer (--no-open to just write it)",
        default: true,
      },
      embedPatch: {
        kind: "boolean",
        brief: "Carry the diff in the review so it opens without the repo (CI handoff)",
        optional: true,
      },
      pr: {
        kind: "parsed",
        placeholder: "pull-request",
        parse: String,
        brief:
          "The pull request reviewed: its URL, owner/repo#123, or its number (repo from origin)",
        optional: true,
      },
      json: {
        kind: "boolean",
        brief: "Emit the outcome as JSON on stdout for an agent to parse",
        optional: true,
      },
      pretty: PRETTY_FLAG,
      dryRun: {
        kind: "boolean",
        brief: "Gate and report exactly as emit would, but write nothing and open nothing",
        optional: true,
      },
      diagrams: {
        kind: "parsed",
        placeholder: "dir",
        parse: String,
        brief: "Also write each reladraw diagram as SVG (light and dark) into this directory",
        optional: true,
      },
    },
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "The draft folder; default .rvw/review/ in the checkout",
          parse: String,
          placeholder: "draft",
          optional: true,
        },
      ],
    },
  },
  async func(this: LocalContext, flags: EmitFlags, draftPath: string | undefined): Promise<void> {
    const layout = jsonLayout(flags);
    const emitted = await emitDraft(this, flags, draftPath);
    switch (emitted.kind) {
      case "cannotRun":
        writeCannotRun(this, layout, emitted.error);
        return;
      case "refused":
        writeRefusal(this, layout, emitted.refusal);
        return;
      case "written":
        reportEmitted(this, layout, emitted.written);
    }
  },
});

function writePreviews(context: LocalContext, previews: PreviewText | null): void {
  if (previews === null) {
    return;
  }
  for (const line of previews.stdout) {
    context.process.stdout.write(`${line}\n`);
  }
  for (const line of previews.stderr) {
    context.process.stderr.write(`${line}\n`);
  }
}

function writeRefusal(context: LocalContext, layout: JsonLayout | null, refusal: Refusal): void {
  const { label, problems, located, dryRun, overviewWords, diagrams } = refusal;
  context.process.exitCode = EXIT_PROBLEMS;
  if (layout !== null) {
    const outcome: EmitOutcome = { ok: false, dryRun, problems, located, overviewWords, diagrams };
    writeJson(context, outcome, layout);
    return;
  }
  if (overviewWords !== null) {
    context.process.stdout.write(`${overviewWordsLine(overviewWords)}\n`);
  }
  writePreviews(context, refusal.previews);
  writeProblems(
    context,
    `${label} refused: ${located.length} problem(s) — nothing written`,
    located,
  );
}

function layerCoverage(layers: ReviewArtifact["layers"], patch: string): CoverageReport | null {
  if (layers.length === 0) {
    return null;
  }
  const scored = coverageOfPatch(patch, layerExtentsOf(layers));
  return scored.ok ? scored.report : null;
}

function reportEmitted(
  context: LocalContext,
  layout: JsonLayout | null,
  written: EmitWritten,
): void {
  context.process.exitCode = EXIT_READY;
  const { artifact, pr, prepared } = written;
  const coverage = layerCoverage(artifact.layers, written.patch);
  if (layout === null) {
    writeEmittedText(context, written, coverage);
    return;
  }
  const gap = pr === null ? null : postableGap(artifact);
  const unlinked = pr === null ? postableGap(artifact) : null;
  const outcome: EmitOutcome = {
    ok: true,
    draft: prepared.draft,
    out: written.out,
    kind: written.kind,
    dryRun: written.dryRun,
    repo: prepared.repoPath,
    base: prepared.base,
    head: prepared.head,
    opened: written.opened,
    embedded: written.embedded,
    pr,
    withoutPostable: gap === null ? null : gap.missing,
    postableWithoutPr: unlinked === null ? null : unlinked.total - unlinked.missing,
    coverage: coverage === null ? null : emitCoverageSummary(coverage),
    warnings: written.warnings,
    overviewWords: written.overviewWords,
    diagrams: written.diagrams,
  };
  writeJson(context, outcome, layout);
}

function postableLines(artifact: ReviewArtifact, pr: PullRequest | null): string[] {
  if (pr !== null) {
    const gap = postableGap(artifact);
    return gap.missing > 0 ? [postableGapLine(gap)] : [];
  }
  const unlinked = unlinkedPostableLine(postableGap(artifact));
  return unlinked === null ? [] : [unlinked];
}

function writeEmittedText(
  context: LocalContext,
  written: EmitWritten,
  coverage: CoverageReport | null,
): void {
  const { prepared, out, pr } = written;
  const lines = [
    `${prepared.repoPath}: ${prepared.base}...${prepared.head}`,
    ...(pr === null ? [] : [`pull request: ${pullRequestUrl(pr)}`]),
    out === null
      ? "dry run: nothing written — every anchor places, every link resolves"
      : `${out}: written — every anchor places, every link resolves`,
  ];
  if (written.embedded) {
    lines.push(
      out === null
        ? "the diff would be embedded — the review would open without the repo"
        : "the diff is embedded — this review opens without the repo",
    );
  }
  lines.push(
    ...postableLines(written.artifact, pr),
    ...(coverage === null ? [] : emitCoverageLines(coverage)),
    overviewWordsLine(written.overviewWords),
  );
  context.process.stdout.write(lines.map((line) => `${line}\n`).join(""));
  const said = written.warnings.map((warning) => describeWarning(warning));
  writePreviews(context, previewsOf(written.diagrams, said));
  context.process.stderr.write(`${draftLine(prepared.draft)}\n`);
  writeWarnings(context, written.warnings, prepared.map);
  if (written.opened) {
    context.process.stdout.write(`opening ${out} in Reviewer\n`);
  }
}

export function draftLine(draft: string): string {
  return `draft: ${draft}`;
}
