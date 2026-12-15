import { mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { buildCommand } from "@stricli/core";
import { errorMessage } from "../../src/shared/errors";
import {
  emitReviewArtifact,
  postableGap,
  postableGapLine,
  unlinkedPostableLine,
} from "../../src/tools/review-emit";
import { pullRequestUrl, type PullRequest } from "../../src/shared/pull-request";
import { describeProblem, describeWarning } from "../../src/tools/review-problem-text";
import type {
  ValidationDeps,
  ValidationProblem,
  ValidationWarning,
} from "../../src/tools/review-problems";
import {
  coverageOfPatch,
  layerExtentsOf,
  type CoverageReport,
} from "../../src/tools/review-coverage";
import type { ReviewArtifact, ReviewComment, ReviewOverview } from "../../src/shared/review";
import type { ReviewFiles } from "../../src/shared/review-files/names";
import { reviewFromFiles } from "../../src/shared/review-files/read";
import type { FolderLayer } from "../../src/shared/review-files/read-layers";
import { filesOfArtifact } from "../../src/shared/review-files/write";
import { reviewKindOf, type ReviewKind } from "../../src/shared/review-kind";
import {
  sealedFiles,
  writeReviewFolder,
  writeReviewZip,
  type ReviewWrite,
} from "../../src/shared/node/review-store/write";
import {
  emitCoverageLines,
  emitCoverageSummary,
  type EmitCoverageSummary,
} from "../coverage-report";
import { checkPins, stampEmitted } from "../draft";
import { capturePatch } from "../git";
import { launchReviewer } from "../launch";
import {
  locatedFileProblem,
  locatedLine,
  locatedProblems,
  type FolderMap,
  type LocatedProblem,
} from "../located";
import { readPullRequestArg, resolvePullRequest } from "../pull-request";
import {
  defaultReviewPath,
  outInsideReview,
  NO_OVERVIEW_PROBLEM,
  readCliReview,
} from "../review-source";
import { reviewFileName, reviewsDir } from "../../src/shared/node/reviews-dir";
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
import {
  diagramDeps,
  diagramPreviewText,
  mentionsMermaid,
  writeDiagramPreviews,
  type DiagramPreviewsOutcome,
} from "../diagrams";
import { headFailureMessage, headFiles } from "../head-files";
import { overviewWordsLine, overviewWordsOf } from "../../src/tools/review-words";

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

type EmitFlags = JsonFlags & {
  readonly repo?: string;
  readonly draft?: string;
  readonly out?: string;
  readonly format?: ReviewKind;
  readonly zip?: boolean;
  readonly open: boolean;
  readonly embedPatch?: boolean;
  readonly pr?: string;
  readonly dryRun?: boolean;
  readonly diagrams?: string;
};

type DraftContent = {
  readonly overview?: ReviewOverview;
  readonly comments: readonly ReviewComment[];
  readonly layers: readonly FolderLayer[];
};

type Prepared = {
  readonly draft: string;
  readonly content: DraftContent;
  readonly repoPath: string;
  readonly base: string;
  readonly head: string;
  readonly baseSha: string;
  readonly headSha: string;
  readonly pr: PullRequest | null;
  readonly map: FolderMap;
  readonly draftFiles: ReviewFiles;
};

type Preparation =
  | { readonly kind: "ready"; readonly prepared: Prepared }
  | { readonly kind: "cannotRun"; readonly error: CliError }
  | {
      readonly kind: "refused";
      readonly label: string;
      readonly located: readonly LocatedProblem[];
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
    const dryRun = flags.dryRun === true;
    const output = outputOf(flags);
    if (!output.ok) {
      writeCannotRun(this, layout, output.error);
      return;
    }
    const prArg = flags.pr === undefined ? null : readPullRequestArg(flags.pr);
    if (prArg !== null && !prArg.ok) {
      writeCannotRun(this, layout, prArg.error);
      return;
    }

    const preparation = await prepare(this, flags, draftPath);
    if (preparation.kind === "cannotRun") {
      writeCannotRun(this, layout, preparation.error);
      return;
    }
    if (preparation.kind === "refused") {
      writeRefusal(this, layout, {
        label: preparation.label,
        dryRun,
        problems: [],
        located: preparation.located,
        overviewWords: null,
        diagrams: null,
      });
      return;
    }
    const prepared = preparation.prepared;
    const { content, repoPath, base, head, map } = prepared;

    let pr = prepared.pr;
    if (prArg !== null) {
      const resolvedPr = resolvePullRequest(this.env, repoPath, prArg.arg);
      if (!resolvedPr.ok) {
        writeCannotRun(this, layout, resolvedPr.error);
        return;
      }
      pr = resolvedPr.pr;
    }

    const capture = capturePatch(this.env, repoPath, prepared.baseSha, prepared.headSha);
    if (!capture.ok) {
      writeCannotRun(this, layout, { code: "gitFailed", message: capture.message });
      return;
    }

    const headReads = headFiles(this.env, repoPath, prepared.headSha);

    const gate = (deps: ValidationDeps): ReturnType<typeof emitReviewArtifact> =>
      emitReviewArtifact({
        repo: repoPath,
        base,
        head,
        reviewedHead: prepared.headSha,
        ...(pr === null ? {} : { pr }),
        patch: capture.patch,
        embedPatch: flags.embedPatch === true,
        comments: content.comments,
        layers: content.layers,
        overview: content.overview,
        deps: { ...deps, ...headReads.deps },
      });
    const diagramChecks = await diagramDeps(
      gate,
      mentionsMermaid([content.overview, content.layers]),
    );
    if (!diagramChecks.ok) {
      writeCannotRun(this, layout, {
        code: "diagramCheckUnavailable",
        message: diagramChecks.message,
      });
      return;
    }
    const result = gate(diagramChecks.deps);

    if (headReads.failures().length > 0) {
      writeCannotRun(this, layout, {
        code: "gitFailed",
        message: headFailureMessage(headReads.failures()),
      });
      return;
    }

    const overviewWords = overviewWordsOf({ overview: content.overview });

    const diagrams =
      flags.diagrams === undefined
        ? null
        : writeDiagramPreviews(this.cwd, flags.diagrams, {
            overview: content.overview,
            layers: content.layers,
          });
    const writePreviews = (saidElsewhere: readonly string[]): void => {
      if (diagrams === null) {
        return;
      }
      const text = diagramPreviewText(diagrams, new Set(saidElsewhere));
      for (const line of text.stdout) {
        this.process.stdout.write(`${line}\n`);
      }
      for (const line of text.stderr) {
        this.process.stderr.write(`${line}\n`);
      }
    };

    if (!result.ok) {
      writeRefusal(
        this,
        layout,
        {
          label: `draft ${prepared.draft}`,
          dryRun,
          problems: result.problems,
          located: locatedProblems(result.problems, map),
          overviewWords,
          diagrams,
        },
        writePreviews,
      );
      return;
    }

    const files = filesOfArtifact(result.artifact);
    const readBack = reviewFromFiles(files, "strict");
    if (!readBack.ok) {
      writeRefusal(this, layout, {
        label: `draft ${prepared.draft}`,
        dryRun,
        problems: [],
        located: readBack.problems.map(locatedFileProblem),
        overviewWords,
        diagrams,
      });
      return;
    }

    const target = outPathFor(this, flags.out, prepared, Date.now(), output.kind);
    const inside = outInsideReview(target);
    if (inside !== null) {
      writeCannotRun(this, layout, inside);
      return;
    }
    const out = dryRun ? null : target;
    if (out !== null) {
      const written = await writeSealed(out, output.kind, files);
      if (!written.ok) {
        writeCannotRun(this, layout, written.error);
        return;
      }
      const stamped = stampEmitted(prepared.draft, prepared.draftFiles, out);
      if (!stamped.ok) {
        this.process.stderr.write(
          `${stamped.error.message} — the review is written; rvw init will refuse this draft until it is removed\n`,
        );
      }
    }

    // The review exists from here on; nothing below may change the exit code.
    let opened = false;
    if (out !== null && flags.open) {
      const launched = launchReviewer(this.platform, out, null, true);
      if (launched.ok) {
        opened = true;
      } else {
        this.process.stderr.write(`${launched.message}\n`);
        this.process.stderr.write(`the review is written — retry with: rvw open ${out}\n`);
      }
    }

    const embedded = flags.embedPatch === true && capture.patch.length > 0;
    const gap = pr === null ? null : postableGap(result.artifact);
    const unlinked = pr === null ? postableGap(result.artifact) : null;
    const coverage = layerCoverage(result.artifact.layers, capture.patch);

    if (layout === null) {
      this.process.stdout.write(`${repoPath}: ${base}...${head}\n`);
      if (pr !== null) {
        this.process.stdout.write(`pull request: ${pullRequestUrl(pr)}\n`);
      }
      this.process.stdout.write(
        out === null
          ? "dry run: nothing written — every anchor places, every link resolves\n"
          : `${out}: written — every anchor places, every link resolves\n`,
      );
      if (embedded) {
        this.process.stdout.write(
          out === null
            ? "the diff would be embedded — the review would open without the repo\n"
            : "the diff is embedded — this review opens without the repo\n",
        );
      }
      if (gap !== null && gap.missing > 0) {
        this.process.stdout.write(`${postableGapLine(gap)}\n`);
      }
      const unlinkedLine = unlinked === null ? null : unlinkedPostableLine(unlinked);
      if (unlinkedLine !== null) {
        this.process.stdout.write(`${unlinkedLine}\n`);
      }
      if (coverage !== null) {
        for (const line of emitCoverageLines(coverage)) {
          this.process.stdout.write(`${line}\n`);
        }
      }
      this.process.stdout.write(`${overviewWordsLine(overviewWords ?? 0)}\n`);
      writePreviews(result.warnings.map((warning) => describeWarning(warning)));
      this.process.stderr.write(`${draftLine(prepared.draft)}\n`);
      writeWarnings(this, result.warnings, map);
      if (opened) {
        this.process.stdout.write(`opening ${out} in Reviewer\n`);
      }
    } else {
      const outcome: EmitOutcome = {
        ok: true,
        draft: prepared.draft,
        out,
        kind: output.kind,
        dryRun,
        repo: repoPath,
        base,
        head,
        opened,
        embedded,
        pr,
        withoutPostable: gap === null ? null : gap.missing,
        postableWithoutPr: unlinked === null ? null : unlinked.total - unlinked.missing,
        coverage: coverage === null ? null : emitCoverageSummary(coverage),
        warnings: result.warnings,
        overviewWords: overviewWords ?? 0,
        diagrams,
      };
      writeJson(this, outcome, layout);
    }
    this.process.exitCode = EXIT_READY;
  },
});

type Output = { ok: true; kind: ReviewKind } | { ok: false; error: CliError };

function outputOf(flags: EmitFlags): Output {
  if (flags.zip === true && flags.format !== undefined && flags.format !== "zip") {
    return conflict(`--zip and --format ${flags.format} ask for two forms — drop one`);
  }
  const asked = flags.zip === true ? "zip" : (flags.format ?? null);
  if (flags.out === undefined) {
    return { ok: true, kind: asked ?? "folder" };
  }
  const named = reviewKindOf(flags.out);
  if (named === null) {
    return {
      ok: false,
      error: {
        code: "badArtifactPath",
        message:
          "--out must end with .reviewer (a folder) or .reviewer.zip so the review can be opened",
      },
    };
  }
  if (asked !== null && asked !== named) {
    return conflict(`--out ${flags.out} is a ${named} and the flags ask for a ${asked} — drop one`);
  }
  return { ok: true, kind: named };
}

function conflict(message: string): Output {
  return { ok: false, error: { code: "flagConflict", message } };
}

async function prepare(
  context: LocalContext,
  flags: EmitFlags,
  draftPath: string | undefined,
): Promise<Preparation> {
  if (draftPath !== undefined && flags.draft !== undefined) {
    return cannotRun("flagConflict", "a draft path and --draft name two drafts — drop one");
  }
  const named = draftPath ?? flags.draft;
  if (named === undefined) {
    const found = defaultReviewPath(context.env, context.cwd, flags.repo);
    return found.ok
      ? await prepareFolder(context, found.path)
      : { kind: "cannotRun", error: found.error };
  }
  if (isDirectory(resolve(context.cwd, named))) {
    return await prepareFolder(context, named);
  }
  if (reviewKindOf(named) === "zip") {
    return writtenNotDraft(named);
  }
  return cannotRun(
    "badArtifactPath",
    `${named} is not a draft folder — rvw init starts one at .rvw/review/ in the checkout`,
  );
}

function writtenNotDraft(path: string): Preparation {
  return cannotRun(
    "badArtifactPath",
    `${path} is a written review, not a draft — rvw unpack --draft ${path} makes an editable draft of it`,
  );
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function cannotRun(code: CliError["code"], message: string): Preparation {
  return { kind: "cannotRun", error: { code, message } };
}

async function prepareFolder(context: LocalContext, path: string): Promise<Preparation> {
  const read = await readCliReview(context.cwd, path);
  if (read.kind === "cannotRun") {
    return read;
  }
  if (read.kind === "refused") {
    return {
      kind: "refused",
      label: `draft ${path}`,
      located: [
        ...(read.overviewPending ? [NO_OVERVIEW_PROBLEM] : []),
        ...read.problems.map(locatedFileProblem),
        ...read.overviewProblems,
      ],
    };
  }
  const review = read.review;
  if (review.form !== "draft") {
    return writtenNotDraft(path);
  }
  if (review.overviewPending) {
    return { kind: "refused", label: `draft ${path}`, located: [NO_OVERVIEW_PROBLEM] };
  }
  const pins = checkPins(context.env, review.reviewJson);
  if (!pins.ok) {
    return { kind: "cannotRun", error: pins.error };
  }
  const { reviewJson } = review;
  return {
    kind: "ready",
    prepared: {
      draft: review.root,
      content: {
        ...(review.overview === null ? {} : { overview: review.overview }),
        comments: review.comments,
        layers: review.layers,
      },
      repoPath: reviewJson.repo,
      base: reviewJson.base,
      head: reviewJson.head,
      baseSha: pins.base,
      headSha: pins.head,
      pr: reviewJson.pr ?? null,
      map: {
        locations: review.locations,
        comments: review.comments,
        layers: review.layers,
        overviewBody: review.overview?.body ?? null,
      },
      draftFiles: review.files,
    },
  };
}

type Written = { ok: true } | { ok: false; error: CliError };

async function writeSealed(
  out: string,
  kind: "folder" | "zip",
  files: ReturnType<typeof filesOfArtifact>,
): Promise<Written> {
  const sealed = sealedFiles(files);
  if (!sealed.ok) {
    return {
      ok: false,
      error: {
        code: "internal",
        message: `the review's own review.json did not seal (${sealed.problems.map((problem) => locatedLine(locatedFileProblem(problem))).join("; ")}) — this is a bug`,
      },
    };
  }
  try {
    mkdirSync(dirname(out), { recursive: true });
  } catch (error) {
    return {
      ok: false,
      error: { code: "writeFailed", message: `cannot write ${out}: ${errorMessage(error)}` },
    };
  }
  const written =
    kind === "folder"
      ? await writeReviewFolder(out, sealed.files)
      : await writeReviewZip(out, sealed.files);
  return writtenOrError(out, written);
}

export function writtenOrError(out: string, written: ReviewWrite): Written {
  if (written.ok) {
    return { ok: true };
  }
  switch (written.code) {
    case "exists":
      return {
        ok: false,
        error: {
          code: "outExists",
          message: `${out} already exists — a review is never replaced; remove it or pick another --out`,
        },
      };
    case "wrongExtension":
      return {
        ok: false,
        error: {
          code: "badArtifactPath",
          message: `${out} does not end with the suffix of the form being written`,
        },
      };
    case "badEntryName":
      return {
        ok: false,
        error: {
          code: "writeFailed",
          message: `cannot write ${out}: the file ${written.name} has a name no review holds (${written.reason})`,
        },
      };
    case "writeFailed":
      return {
        ok: false,
        error: {
          code: "writeFailed",
          message: `cannot write ${out}: ${written.errno ?? "the write failed"}`,
        },
      };
    case "tooLarge":
    case "tooManyEntries":
    case "tooDeep":
    case "duplicateEntry":
      return {
        ok: false,
        error: {
          code: "writeFailed",
          message: `cannot write ${out}: the review is past what a review file may hold (${written.code})`,
        },
      };
  }
}

type Refusal = Omit<Extract<EmitOutcome, { ok: false }>, "ok"> & { readonly label: string };

function writeRefusal(
  context: LocalContext,
  layout: JsonLayout | null,
  refusal: Refusal,
  writePreviews?: (saidElsewhere: readonly string[]) => void,
): void {
  const { label, problems, located, dryRun, overviewWords, diagrams } = refusal;
  if (layout === null) {
    if (overviewWords !== null) {
      context.process.stdout.write(`${overviewWordsLine(overviewWords)}\n`);
    }
    writePreviews?.(problems.map((problem) => describeProblem(problem)));
    const lines = located.map((problem) => locatedLine(problem));
    context.process.stderr.write(
      `${label} refused: ${lines.length} problem(s) — nothing written\n`,
    );
    for (const line of lines) {
      context.process.stderr.write(`${line}\n`);
    }
  } else {
    const outcome: EmitOutcome = {
      ok: false,
      dryRun,
      problems,
      located,
      overviewWords,
      diagrams,
    };
    writeJson(context, outcome, layout);
  }
  context.process.exitCode = EXIT_PROBLEMS;
}

function layerCoverage(layers: ReviewArtifact["layers"], patch: string): CoverageReport | null {
  if (layers.length === 0) {
    return null;
  }
  const scored = coverageOfPatch(patch, layerExtentsOf(layers));
  return scored.ok ? scored.report : null;
}

export function outPathFor(
  context: LocalContext,
  out: string | undefined,
  range: { readonly repoPath: string; readonly base: string; readonly head: string },
  stamp: number,
  kind: ReviewKind,
): string {
  if (out !== undefined) {
    return resolve(context.cwd, out);
  }
  const name = reviewFileName(range, stamp, kind);
  return resolve(context.cwd, join(reviewsDir(context.env, context.home), name));
}

export function draftLine(draft: string): string {
  return `draft: ${draft}`;
}
