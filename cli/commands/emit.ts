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
import {
  describeProblem,
  describeWarning,
  type ValidationDeps,
  type ValidationProblem,
  type ValidationWarning,
} from "../../src/tools/review-validator";
import {
  coverageOfPatch,
  layerExtentsOf,
  type CoverageReport,
} from "../../src/tools/review-coverage";
import type { ReviewArtifact, ReviewComment, ReviewOverview } from "../../src/shared/review";
import type { ReviewFiles } from "../../src/shared/review-files/names";
import { reviewFromFiles, type FolderLayer } from "../../src/shared/review-files/read";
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

// `rvw emit` — the one authoring verb, and the whole of "present this review". The calling
// agent has already done the review; everything this command asks of it beyond the findings
// themselves is friction, so everything that can be worked out is worked out:
//
//   - the draft is the folder `rvw init` started at `.rvw/review/` in the checkout, read with no
//     flag at all; the range comes from its `review.json`, held to the commits it pinned, so the
//     review is gated against the diff the author wrote it against or not at all (a moved ref is
//     exit 2, naming `rvw init --repin`);
//   - the review is written as a `.reviewer` folder in rvw's managed reviews dir, sealed with the
//     digest of its files, and **opened** on a clean write, so presenting a review is one call.
//     `--zip` writes the same review as one `.reviewer.zip` file to send; `--no-open` is for a
//     caller that wants the review and not the window.
//
// The draft is a positional path or `--draft` naming a folder, else the folder at `.rvw/review/`;
// every written review names the draft it was read from (`draft: <path>` on stderr, `draft` under
// `--json`).
//
// What has not moved is the gate: the range's patch is captured through the shared runner, the
// draft is folded in, and the pure `emitReviewArtifact` proves every anchor places against that
// diff before a byte reaches disk. A refused draft is not a bad file, it is no file. A draft's
// problems are printed where they sit — `findings/020-x.md:3:7 badPlace …` — through the core's
// location map (`cli/located.ts`). Before a folder or a zip is written, its files are read back by
// the same core the app reads them with, so nothing the gate passes is a review the app refuses.
//
// The review lands in rvw's managed reviews dir unless `--out` says otherwise, refs-only (no
// embedded patch). The only thing `rvw` writes inside the repository under review is the draft
// itself (`cli/draft.ts` says why); a written review never goes there. `--embed-patch` is the one
// exception to refs-only, for the one case refs cannot serve: a review emitted somewhere the reader
// is not. It costs the reader nothing — the app prefers the checkout whenever it has one and reads
// the embedded diff only where it does not (`shared/review.ts`, `pinReview`) — so the help text
// must not warn that an embedded review is frozen.
//
// `--pr` says the review is of a pull request, by URL, `owner/repo#123` or bare number (whose
// owner and repo come from `origin` — `cli/pull-request.ts`); the draft records it at `rvw init
// --pr`, and `--pr` here replaces that. It is echoed back like the range, and asks for one
// informational line: how many comments carry no `postable`. That count is never a problem and
// never moves the exit code. Without `--pr` the line turns round: comments that *do* carry
// `postable` on a review naming no pull request are counted (`unlinkedPostableLine` says why it
// is worded as it is).
//
// A draft's keys are the core's to refuse, file by file. A clean write of a review with layers says
// how much of the diff those layers cover (`cli/coverage-report.ts`). Informational: it never moves the exit.
//
// A clean write also passes on the gate's warnings (`reviewWarnings`) — on stderr as `warning:`
// lines, or as `warnings` under `--json`. They never move the exit code, and are said only once
// the draft is otherwise clean, because a refusal is a list of things to fix and advice would
// dilute it.
//
// Code outside the diff is checked against the head the range resolved to (`cli/head-files.ts`),
// the commit the artifact records as `reviewedHead`; a read git could not make is exit 2.
//
// `--dry-run` is the whole of the above minus its two effects: gated and reported exactly as a
// write would be, no review written, the app not opened, and the exit code the real emit would
// give, so a loop can stop on 0. Replacing an earlier review on re-emit was rejected: two reviews
// of one range in two styles are legitimate, and nothing says which earlier one a new one
// supersedes. A dry run names no output path (`out: null`), because the default is timestamped at
// write and a path no run creates is a path an agent goes looking for.
//
// Every gated run prints how many words of running prose the overview has
// (`tools/review-words.ts`); `overviewWords` under `--json`.
//
// A layer range in the draft may name a whole file — a bare path in `ranges:` — which the pure gate expands into that file's hunks (`tools/whole-file-ranges.ts`).
//
// `--diagrams <dir>` writes every reladraw diagram in the draft as SVG (`tools/diagram-previews.ts`)
// — refused or not, dry or not, never moving the exit code. A relative directory is under the cwd,
// usually the checkout; the help names one outside it, because SVGs left there are untracked files
// in the reader's tree, and a Review Pull Request… worktree holding them counts as holding work.
//
// Exit 2 = the shell could not run (bad flags, unresolvable or moved ref, git failure, no draft,
// an existing destination, an unwritable out, a mermaid that will not load); exit 1 = it ran and
// the gate refused (nothing written, each problem located); exit 0 = the review is written. A launch
// that fails *after* a clean write is still exit 0: the review is real, the window is not.

/** What `--json` reports. The success arm carries the resolved range as well as the path,
 * because the range is a decision this command made on the caller's behalf. `opened` says
 * whether the app was actually asked to show it. */
type EmitOutcome =
  | {
      readonly ok: true;
      /** The draft folder it was read from. */
      readonly draft: string;
      /** Where the review was written; null under `--dry-run`. */
      readonly out: string | null;
      /** Which form it was (or under `--dry-run` would be) written in. */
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
      /** Advice that changed nothing about writing it. */
      readonly warnings: readonly ValidationWarning[];
      readonly overviewWords: number;
      readonly diagrams: DiagramPreviewsOutcome | null;
    }
  | {
      readonly ok: false;
      readonly dryRun: boolean;
      /** The gate's problems as it reports them (empty when the folder itself was refused). */
      readonly problems: readonly ValidationProblem[];
      /** Every problem where it sits in the folder, as the text form prints it. */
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

/** What the draft authored, for the gate. */
type DraftContent = {
  readonly overview?: ReviewOverview;
  readonly comments: readonly ReviewComment[];
  readonly layers: readonly FolderLayer[];
};

/** A draft ready for the gate. */
type Prepared = {
  /** The draft folder. */
  readonly draft: string;
  readonly content: DraftContent;
  readonly repoPath: string;
  readonly base: string;
  readonly head: string;
  /** The commits the patch is captured between and `head` is recorded as (`reviewedHead`): the
   * draft's pins. */
  readonly baseSha: string;
  readonly headSha: string;
  readonly pr: PullRequest | null;
  /** Where the folder's fields sit, for locating the gate's problems. */
  readonly map: FolderMap;
  /** The draft's files as read, which the stamp left after a write records. */
  readonly draftFiles: ReviewFiles;
};

type Preparation =
  | { readonly kind: "ready"; readonly prepared: Prepared }
  | { readonly kind: "cannotRun"; readonly error: CliError }
  /** The folder itself was refused, before any gate: each problem already located. */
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
        // Read in the body rather than by a throwing `parse`, so a bad value is a cannot-run
        // with a `badPullRequest` code (and a `--json` envelope) like every other refusal.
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
    // The output is settled before anything is read: a destination the app cannot open is a usage
    // error, not work to do.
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
        // The read of files at the head the pure gate may not make (`cli/head-files.ts`).
        deps: { ...deps, ...headReads.deps },
      });
    // The diagram checkers the pure gate may not import itself (`cli/diagrams.ts`), mermaid's
    // verdicts resolved by asking the gate which sources it wants; mermaid only loads when the
    // prose can hold a fence of it.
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

    // A file the gate could not read leaves its verdict incomplete, so nothing is written and
    // nothing is reported as if it were the whole answer.
    if (headReads.failures().length > 0) {
      writeCannotRun(this, layout, {
        code: "gitFailed",
        message: headFailureMessage(headReads.failures()),
      });
      return;
    }

    const overviewWords = overviewWordsOf({ overview: content.overview });

    // Drawn off the draft rather than the artifact, so a refused draft gets them too.
    const diagrams =
      flags.diagrams === undefined
        ? null
        : writeDiagramPreviews(this.cwd, flags.diagrams, {
            overview: content.overview,
            layers: content.layers,
          });
    // `saidElsewhere`: the sentences this run's report prints anyway — the refusal's problems,
    // a clean run's warnings — which a preview counts rather than repeats (`previewLines`).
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

    // The review is read back by the core the app reads it with before it is written: the gate
    // judged the artifact, and a text the folder form cannot hold would otherwise be a review that
    // passed here and does not open.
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

    // The dry run stops short of both effects, and reports the rest exactly as a write would.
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
      // So the next `rvw init` can replace a draft that is safe in this review.
      const stamped = stampEmitted(prepared.draft, prepared.draftFiles, out);
      if (!stamped.ok) {
        this.process.stderr.write(
          `${stamped.error.message} — the review is written; rvw init will refuse this draft until it is removed\n`,
        );
      }
    }

    // Past this point the review exists (or, dry, never will), so nothing below may change the
    // exit code. A launch that fails is reported and then let go: `rvw open` can retry it.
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

    // An empty range cannot carry a diff, so `--embed-patch` over one silently produces the
    // refs-only file it was asked not to. Report what was written, never what was requested.
    const embedded = flags.embedPatch === true && capture.patch.length > 0;
    const gap = pr === null ? null : postableGap(result.artifact);
    const unlinked = pr === null ? postableGap(result.artifact) : null;
    const coverage = layerCoverage(result.artifact.layers, capture.patch);

    if (layout === null) {
      // The range first: it is the one thing this command may have decided on the caller's
      // behalf, so a defaulted `--base` is never a surprise discovered later in the app.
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

/** The form to write: `--out`'s suffix, else `--zip` or `--format`, else a folder. Two of them
 * that disagree are a conflict, not a precedence to remember. */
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

/** The draft folder a path or `--draft` names, else the one at `.rvw/review/`. */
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

/** A folder or a zip, sealed with the digest of its files, never over anything already there. */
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

/** A shell's write answer as the CLI's. Shared by `pack` and `unpack`. */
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
    // The writer refuses what its own reader would refuse; nothing rvw emits from a gated review
    // comes near these caps, so reaching one is a review too large to hold, said as such.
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

/** What a refused run reports: the gate's refusal arm of `EmitOutcome`, plus the label the text
 * names the draft by. */
type Refusal = Omit<Extract<EmitOutcome, { ok: false }>, "ok"> & { readonly label: string };

/** A draft the gate refused: every problem, nothing written, exit 1. In
 * text the word count and the previews come first (`writePreviews`, which counts a preview's
 * finding the problems below say anyway rather than repeating it), then the refusal on stderr. */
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
    // Name the *draft*. The output path is not a candidate here — nothing was written, and
    // an earlier version of this message printed a timestamped path that never existed,
    // sending the agent to look for a file no run had ever created.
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

/** The layers' coverage of the captured diff, or null for a review with no layers — which has
 * no walkthrough to be incomplete — and for a patch coverage cannot read, which the gate has
 * already refused as `missingPatch` by the time a clean write reaches here. */
function layerCoverage(layers: ReviewArtifact["layers"], patch: string): CoverageReport | null {
  if (layers.length === 0) {
    return null;
  }
  const scored = coverageOfPatch(patch, layerExtentsOf(layers));
  return scored.ok ? scored.report : null;
}

/** Where the review lands: the given `--out`, or a unique name in rvw's managed reviews dir
 * when none was given, ending with the suffix of the form being written. Resolved absolute — against the caller's cwd, the same directory their
 * shell would have resolved a relative `--out` against — because that is what the launcher
 * requires: an `open` launch does not control the working directory a relative path would
 * resolve against. The default's two halves are the context's too (`$RVW_HOME`, else
 * `~/.rvw/reviews` under `home`) and `stamp` is the command's `Date.now()`, so where an
 * `--out`-less emit writes is proven without a repo to emit from. */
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
  const name = reviewFileName(range.repoPath, range.base, range.head, stamp, kind);
  return resolve(context.cwd, join(reviewsDir(context.env, context.home), name));
}

/** The stderr line a written review names its draft on (the header says why it is said). */
export function draftLine(draft: string): string {
  return `draft: ${draft}`;
}
