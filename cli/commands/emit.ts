import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
  problemOfIssue,
  type ValidationDeps,
  type ValidationProblem,
  type ValidationWarning,
} from "../../src/tools/review-validator";
import {
  coverageOfPatch,
  layerExtentsOf,
  type CoverageReport,
} from "../../src/tools/review-coverage";
import { parseJsonDocument, type ReviewArtifact } from "../../src/shared/review";
import { reviewFromFiles } from "../../src/shared/review-files/read";
import { filesOfArtifact } from "../../src/shared/review-files/write";
import { reviewKindOf, reviewSuffix, type ReviewKind } from "../../src/shared/review-kind";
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
import { unknownDraftKeys, withoutDuplicates } from "../draft-keys";
import { checkPins } from "../draft";
import { capturePatch } from "../git";
import { launchReviewer } from "../launch";
import {
  locatedFileProblem,
  locatedLine,
  locatedProblems,
  type FolderMap,
  type LocatedProblem,
} from "../located";
import { shownField } from "../shown-text";
import { resolveRange } from "../range";
import { readPullRequestArg, resolvePullRequest } from "../pull-request";
import {
  defaultReviewPath,
  enclosingReview,
  NO_OVERVIEW_PROBLEM,
  readCliReview,
} from "../review-source";
import { REVIEW_EXTENSION, reviewFileName, reviewsDir } from "../../src/shared/node/reviews-dir";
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
import {
  diagramDeps,
  diagramPreviewText,
  mentionsMermaid,
  writeDiagramPreviews,
  type DiagramPreviewsOutcome,
} from "../diagrams";
import { headFailureMessage, headFiles } from "../head-files";
import { readBodyFile, withOverviewBody } from "../overview-body";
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
// Draft precedence, which is the one decision the folder added: a positional path or `--draft`
// naming a folder is that folder; `--draft` naming a file is a JSON draft, and `--draft -` a JSON
// draft on stdin; with neither, the folder at `.rvw/review/` when there is one, and only then
// stdin. With a folder there, stdin is only peeked at, for a bounded moment
// (`peekStdin`), because an agent's shell often hands a child an open stdin that never
// closes, and reading it to the end would hang the one call that needs no input. A draft found on
// it then is two drafts and nothing to say which, exit 2 (`twoDrafts`): the caller names the folder,
// or takes stdin with `--draft -`. A pipe still open and silent when the peek gives up is taken for
// no draft, without a word: that is what an agent harness's stdin looks like on every call, and a
// warning there fired on the one path the skill teaches and pointed the agent at the deprecated
// JSON draft. A writer slower than the peek still loses its draft to the folder, so every written
// review names the draft it was read from (`draft: <path>` on stderr, `draft` under `--json`), and a
// refusal's first line names it already. With no folder, an empty stdin is no draft (`noDraft`,
// naming `rvw init`), not a malformed one.
//
// The JSON forms still work and each says it is deprecated (`cli/warnings.ts`'s `Deprecation`): a
// JSON draft, `--body`, and a `.reviewer.json` output (`--format json`, or an `--out` naming one).
// Folder and zip are the forms the app opens and the skill teaches; JSON is for an app too old to
// open a folder, until nobody has one.
//
// What has not moved is the gate: the range's patch is captured through the shared runner, the
// draft is folded in, and the pure `emitReviewArtifact` proves every anchor places against that
// diff before a byte reaches disk. A refused draft is not a bad file, it is no file. A folder
// draft's problems are printed where they sit — `findings/020-x.md:3:7 badPlace …` — through the
// core's location map (`cli/located.ts`); a JSON draft's keep their JSON paths. Before a folder or
// a zip is written, its files are read back by the same core the app reads them with, so a text the
// folder form cannot hold (a carriage return in a JSON draft's body) is a located problem here and
// never a review the app refuses.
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
// owner and repo come from `origin` — `cli/pull-request.ts`); a folder draft records it at `rvw
// init --pr`, and `--pr` here replaces that. It is echoed back like the range, and asks for one
// informational line: how many comments carry no `postable`. That count is never a problem and
// never moves the exit code. Without `--pr` the line turns round: comments that *do* carry
// `postable` on a review naming no pull request are counted (`unlinkedPostableLine` says why it
// is worded as it is).
//
// A JSON draft is held to its keys before the gate runs (`cli/draft-keys.ts`); a folder draft's
// keys are the core's to refuse, file by file. A clean write of a review with layers says how much
// of the diff those layers cover (`cli/coverage-report.ts`). Informational: it never moves the exit.
//
// A clean write also passes on the gate's warnings (`reviewWarnings`) — on stderr as `warning:`
// lines, or as `warnings` under `--json`. They never move the exit code, and are said only once
// the draft is otherwise clean, because a refusal is a list of things to fix and advice would
// dilute it. Deprecations are the exception, said on every run (`Deprecation` says why).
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
// A layer range in the draft may name a whole file — `{ "file": path }` in JSON, a bare path in a
// folder's `ranges:` — which the pure gate expands into that file's hunks (`tools/whole-file-ranges.ts`).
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
      /** The draft it was read from: its folder, its file, or `stdin`. */
      readonly draft: string;
      /** Where the review was written; null under `--dry-run`. */
      readonly out: string | null;
      /** Which form it was (or under `--dry-run` would be) written in. */
      readonly kind: ReviewKind;
      readonly dryRun: boolean;
      readonly repo: string;
      readonly base: string;
      /** The ref a defaulted `base` is the fork point with (`origin/main`); null when `--base`
       * was given, and for a folder draft, whose range `rvw init` reported. */
      readonly baseFrom: string | null;
      readonly head: string;
      readonly opened: boolean;
      readonly embedded: boolean;
      readonly pr: PullRequest | null;
      readonly withoutPostable: number | null;
      readonly postableWithoutPr: number | null;
      readonly coverage: EmitCoverageSummary | null;
      /** Advice that changed nothing about writing it, deprecations first. */
      readonly warnings: readonly (Deprecation | ValidationWarning)[];
      readonly overviewWords: number;
      readonly diagrams: DiagramPreviewsOutcome | null;
    }
  | {
      readonly ok: false;
      readonly dryRun: boolean;
      /** The gate's problems as it reports them (empty when the folder itself was refused). */
      readonly problems: readonly ValidationProblem[];
      /** For a folder draft: every problem where it sits in the folder, as the text form prints
       * it. Absent for a JSON draft, whose problems are located by JSON path. */
      readonly located?: readonly LocatedProblem[];
      readonly overviewWords: number | null;
      readonly diagrams: DiagramPreviewsOutcome | null;
      /** Deprecations, which are said refused or not. */
      readonly warnings: readonly Deprecation[];
    };

type EmitFlags = JsonFlags & {
  readonly repo?: string;
  readonly base?: string;
  readonly head?: string;
  readonly draft?: string;
  readonly body?: string;
  readonly out?: string;
  readonly format?: ReviewKind;
  readonly zip?: boolean;
  readonly open: boolean;
  readonly embedPatch?: boolean;
  readonly pr?: string;
  readonly dryRun?: boolean;
  readonly diagrams?: string;
};

/** The keys of an authored JSON draft, and the *only* ones. All three stay `unknown` —
 * untrusted content the single `emitReviewArtifact` authority schema-checks. */
type EmitDraft = { comments?: unknown; layers?: unknown; overview?: unknown };

/** stdin as a draft source, spelled the way every other tool spells it. */
const STDIN = "-";

/** A draft ready for the gate, whichever form it came in. */
type Prepared = {
  /** The draft as the caller handed it over: its folder, its file, or `stdin`. */
  readonly draft: string;
  readonly content: EmitDraft;
  readonly keyProblems: readonly ValidationProblem[];
  readonly repoPath: string;
  readonly base: string;
  readonly head: string;
  /** The commits the patch is captured between and `head` is recorded as (`reviewedHead`): a
   * folder draft's pins, a JSON draft's freshly resolved range. */
  readonly baseSha: string;
  readonly headSha: string;
  readonly baseFrom: string | null;
  readonly pr: PullRequest | null;
  /** Where the folder's fields sit, for locating the gate's problems; null for a JSON draft. */
  readonly map: FolderMap | null;
};

type Preparation =
  | { readonly kind: "ready"; readonly prepared: Prepared }
  | { readonly kind: "cannotRun"; readonly error: CliError }
  /** The folder itself was refused, before any gate: each problem already located. */
  | {
      readonly kind: "refused";
      readonly label: string;
      readonly located: readonly LocatedProblem[];
    }
  /** A JSON draft too deep to read: problems with no file to place them in. */
  | { readonly kind: "tooDeep"; readonly label: string; readonly problems: ValidationProblem[] };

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
      "existing folder or zip is refused, never replaced (a deprecated .reviewer.json output is",
      "overwritten, as it always was). --embed-patch carries the diff inside the",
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
      "Deprecated, each with a warning that never changes the exit code: a JSON draft (--draft <file>,",
      "--draft - or piped stdin when there is no draft folder, while beside one a piped draft is exit 2",
      "until a path or --draft names the one to emit; its keys are overview, comments and",
      "layers; the range is then --repo/--base/--head, defaulting to the branch you are on and its fork",
      "point), --body <file> (overview.body for a JSON draft), and a .reviewer.json output (--format",
      "json, or an --out ending .reviewer.json).",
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
      base: {
        kind: "parsed",
        placeholder: "ref",
        parse: String,
        brief: "A JSON draft's range base (a folder draft pins its own); default the fork point",
        optional: true,
      },
      head: {
        kind: "parsed",
        placeholder: "ref",
        parse: String,
        brief:
          "A JSON draft's range head (a folder draft pins its own); default the branch you are on",
        optional: true,
      },
      draft: {
        kind: "parsed",
        placeholder: "path",
        parse: String,
        brief: "The draft folder; or (deprecated) a JSON draft file, `-` for one on stdin",
        optional: true,
      },
      body: {
        kind: "parsed",
        placeholder: "file",
        parse: String,
        brief: "Deprecated: a markdown file holding a JSON draft's overview.body",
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
        values: ["folder", "zip", "json"],
        brief: "The form to write in the managed dir: folder (default), zip, or json (deprecated)",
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
    const deprecations: Deprecation[] = [];
    if (output.kind === "json") {
      deprecations.push({ kind: "deprecated", use: "jsonOutput" });
    }

    const prArg = flags.pr === undefined ? null : readPullRequestArg(flags.pr);
    if (prArg !== null && !prArg.ok) {
      writeCannotRun(this, layout, prArg.error, deprecations);
      return;
    }

    const preparation = await prepare(this, flags, draftPath, deprecations);
    if (preparation.kind === "cannotRun") {
      writeCannotRun(this, layout, preparation.error, deprecations);
      return;
    }
    if (preparation.kind === "refused" || preparation.kind === "tooDeep") {
      const folder = preparation.kind === "refused";
      writeRefusal(this, layout, {
        label: preparation.label,
        dryRun,
        problems: folder ? [] : preparation.problems,
        ...(folder ? { located: preparation.located } : {}),
        overviewWords: null,
        diagrams: null,
        warnings: deprecations,
      });
      return;
    }
    const prepared = preparation.prepared;
    const { content, repoPath, base, head, baseFrom, map } = prepared;

    let pr = prepared.pr;
    if (prArg !== null) {
      const resolvedPr = resolvePullRequest(this.env, repoPath, prArg.arg);
      if (!resolvedPr.ok) {
        writeCannotRun(this, layout, resolvedPr.error, deprecations);
        return;
      }
      pr = resolvedPr.pr;
    }

    const capture = capturePatch(this.env, repoPath, prepared.baseSha, prepared.headSha);
    if (!capture.ok) {
      writeCannotRun(this, layout, { code: "gitFailed", message: capture.message }, deprecations);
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
      writeCannotRun(
        this,
        layout,
        {
          code: "diagramCheckUnavailable",
          message: diagramChecks.message,
        },
        deprecations,
      );
      return;
    }
    const result = gate(diagramChecks.deps);

    // A file the gate could not read leaves its verdict incomplete, so nothing is written and
    // nothing is reported as if it were the whole answer.
    if (headReads.failures().length > 0) {
      writeCannotRun(
        this,
        layout,
        {
          code: "gitFailed",
          message: headFailureMessage(headReads.failures()),
        },
        deprecations,
      );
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

    const problems = result.ok
      ? [...prepared.keyProblems]
      : withoutDuplicates(prepared.keyProblems, result.problems);
    if (!result.ok || problems.length > 0) {
      writeRefusal(
        this,
        layout,
        {
          label: `draft ${prepared.draft}`,
          dryRun,
          problems,
          ...(map === null ? {} : { located: locatedProblems(problems, map) }),
          overviewWords,
          diagrams,
          warnings: deprecations,
        },
        writePreviews,
      );
      return;
    }

    // A folder or a zip is read back by the core the app reads it with before it is written: the
    // gate judged the artifact, and a text the folder form cannot hold would otherwise be a
    // review that passed here and does not open.
    const folder =
      output.kind === "json"
        ? null
        : { kind: output.kind, files: filesOfArtifact(result.artifact) };
    if (folder !== null) {
      const readBack = reviewFromFiles(folder.files, "strict");
      if (!readBack.ok) {
        // A JSON draft's author wrote JSON fields, not the folder's files, so a carriage return
        // (the one text the gate passes and the folder refuses) is named by its JSON path.
        const returns = map === null ? carriageReturns(content) : [];
        writeRefusal(this, layout, {
          label: `draft ${prepared.draft}`,
          dryRun,
          problems: returns,
          ...(returns.length > 0 ? {} : { located: readBack.problems.map(locatedFileProblem) }),
          overviewWords,
          diagrams,
          warnings: deprecations,
        });
        return;
      }
    }

    // The dry run stops short of both effects, and reports the rest exactly as a write would.
    const target = outPathFor(this, flags.out, prepared, Date.now(), output.kind);
    const enclosing = enclosingReview(target);
    if (enclosing !== null) {
      writeCannotRun(
        this,
        layout,
        {
          code: "flagConflict",
          message: `--out ${target} is inside the review folder ${enclosing}, which holds only a review's own files — write it elsewhere`,
        },
        deprecations,
      );
      return;
    }
    const out = dryRun ? null : target;
    if (out !== null) {
      const written =
        folder === null
          ? writeJsonArtifact(out, result.bytes)
          : await writeSealed(out, folder.kind, folder.files);
      if (!written.ok) {
        writeCannotRun(this, layout, written.error, deprecations);
        return;
      }
    }

    // Past this point the review exists (or, dry, never will), so nothing below may change the
    // exit code. A launch that fails is reported and then let go: `rvw open` can retry it.
    let opened = false;
    if (out !== null && flags.open) {
      const launched = launchReviewer(this.platform, out);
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
      if (baseFrom !== null) {
        this.process.stdout.write(
          `base: the fork point with ${baseFrom} — pass --base to review against another ref\n`,
        );
      }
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
      writeDeprecations(this, deprecations);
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
        baseFrom,
        head,
        opened,
        embedded,
        pr,
        withoutPostable: gap === null ? null : gap.missing,
        postableWithoutPr: unlinked === null ? null : unlinked.total - unlinked.missing,
        coverage: coverage === null ? null : emitCoverageSummary(coverage),
        warnings: [...deprecations, ...result.warnings],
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
        message: `--out must end with .reviewer (a folder), .reviewer.zip or ${REVIEW_EXTENSION} so the review can be opened`,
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

/** The draft, read and paired with its range, whichever form it came in (the precedence is in
 * the header). Adds to `deprecations` the JSON forms it met. */
async function prepare(
  context: LocalContext,
  flags: EmitFlags,
  draftPath: string | undefined,
  deprecations: Deprecation[],
): Promise<Preparation> {
  if (draftPath !== undefined && flags.draft !== undefined) {
    return cannotRun("flagConflict", "a draft path and --draft name two drafts — drop one");
  }
  const named = draftPath ?? flags.draft;
  if (named === STDIN) {
    return prepareJson(context, flags, STDIN, deprecations);
  }
  if (named !== undefined) {
    if (isDirectory(resolve(context.cwd, named))) {
      return await prepareFolder(context, flags, named);
    }
    // A zip is only ever a written review; read as a JSON draft it would fail on its first byte
    // with a sentence about JSON. (A `.reviewer` folder is a directory, and `prepareFolder` says
    // the same of it once its review.json shows it sealed.)
    if (reviewKindOf(named) === "zip") {
      return writtenNotDraft(named);
    }
    return prepareJson(context, flags, named, deprecations);
  }
  const found = defaultReviewPath(context.env, context.cwd, flags.repo);
  if (found.ok) {
    // Two drafts and nothing to say which: the folder winning silently is how a stale folder
    // once shipped in place of the JSON piped beside it. `peekStdin` is bounded, so an open stdin
    // nobody writes to still costs no hang; one still open and silent at its deadline is taken
    // for none (the header says why it gets no warning).
    if (context.peekStdin() === "text") {
      return cannotRun(
        "twoDrafts",
        `two drafts: the folder at ${found.path} and one piped on stdin — name the one to emit: rvw emit ${found.path} for the folder, or rvw emit --draft - for stdin (deprecated)`,
      );
    }
    return await prepareFolder(context, flags, found.path);
  }
  // No folder: stdin, deprecated, when something was piped; with a terminal there, or nothing on
  // it, the folder's own sentence says where a draft was looked for and how to start one.
  return prepareJson(context, flags, undefined, deprecations, found.error);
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

async function prepareFolder(
  context: LocalContext,
  flags: EmitFlags,
  path: string,
): Promise<Preparation> {
  if (flags.base !== undefined || flags.head !== undefined) {
    return cannotRun(
      "flagConflict",
      "a draft folder pins its own range in review.json — drop --base/--head; rvw init --repin moves the pins, a new rvw init starts another range",
    );
  }
  if (flags.body !== undefined) {
    return cannotRun(
      "flagConflict",
      "a draft folder's overview body is review.md's text — drop --body and write it there",
    );
  }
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
      keyProblems: [],
      repoPath: reviewJson.repo,
      base: reviewJson.base,
      head: reviewJson.head,
      baseSha: pins.base,
      headSha: pins.head,
      baseFrom: null,
      pr: reviewJson.pr ?? null,
      map: {
        locations: review.locations,
        comments: review.comments,
        layers: review.layers,
        overviewBody: review.overview?.body ?? null,
      },
    },
  };
}

function prepareJson(
  context: LocalContext,
  flags: EmitFlags,
  source: string | undefined,
  deprecations: Deprecation[],
  noFolder: CliError | null = null,
): Preparation {
  // The draft is read before git runs, because "you gave me nothing to present" is a fact about
  // the call and costs no spawn to establish.
  const draft = readDraft(context, source, noFolder);
  // A JSON draft was asked for unless there turned out to be no draft at all, and the deprecation
  // is said whether or not it could be read.
  if (draft.kind !== "unreadable" || draft.error.code !== "noDraft") {
    deprecations.push({ kind: "deprecated", use: "jsonDraft" });
  }
  if (draft.kind === "unreadable") {
    return { kind: "cannotRun", error: draft.error };
  }
  // A draft too deep to read is refused before `--body` is folded in or anything else walks it.
  if (draft.kind === "refused") {
    return { kind: "tooDeep", label: draft.label, problems: draft.problems };
  }
  let overview = draft.content.overview;
  if (flags.body !== undefined) {
    deprecations.push({ kind: "deprecated", use: "bodyFlag" });
    const body = readBodyFile(flags.body);
    const merged = body.ok ? withOverviewBody(overview, body.body, flags.body, "refuse") : body;
    if (!merged.ok) {
      return { kind: "cannotRun", error: merged.error };
    }
    overview = merged.overview;
  }
  const resolved = resolveRange(context.env, flags, context.cwd);
  if (!resolved.ok) {
    return { kind: "cannotRun", error: resolved.error };
  }
  const range = resolved.range;
  return {
    kind: "ready",
    prepared: {
      draft: draftName(source),
      content: { ...draft.content, overview },
      keyProblems: draft.keyProblems,
      repoPath: range.repoPath,
      base: range.base,
      head: range.head,
      baseSha: range.baseSha,
      headSha: range.headSha,
      baseFrom: range.baseFrom,
      pr: null,
      map: null,
    },
  };
}

/** Every string in a JSON draft holding a carriage return, as a problem at its JSON path. Walks
 * the draft as the author wrote it (keys in their order, arrays by index), which the depth bound
 * `parseJsonDocument` read it under keeps shallow. */
function carriageReturns(draft: EmitDraft): ValidationProblem[] {
  const found: ValidationProblem[] = [];
  const walk = (value: unknown, path: string): void => {
    if (typeof value === "string") {
      if (value.includes("\r")) {
        found.push({
          kind: "schema",
          path,
          message:
            "holds a carriage return, which the folder form refuses — write LF line endings (--format json, deprecated, still writes it)",
        });
      }
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}[${index}]`));
    } else if (typeof value === "object" && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        walk(item, `${path}.${key}`);
      }
    }
  };
  for (const [key, value] of Object.entries(draft)) {
    walk(value, key);
  }
  return found;
}

type Written = { ok: true } | { ok: false; error: CliError };

/** A `.reviewer.json` as it was always written: the gate's bytes, over whatever is there. */
function writeJsonArtifact(out: string, bytes: string): Written {
  try {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, bytes);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: { code: "writeFailed", message: `cannot write ${out}: ${errorMessage(error)}` },
    };
  }
}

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

/** A draft the gate refused, or one too deep to read: every problem, nothing written, exit 1. In
 * text the word count and the previews come first (`writePreviews`, which counts a preview's
 * finding the problems below say anyway rather than repeating it), then the refusal on stderr. */
function writeRefusal(
  context: LocalContext,
  layout: JsonLayout | null,
  refusal: Refusal,
  writePreviews?: (saidElsewhere: readonly string[]) => void,
): void {
  const { label, problems, located, dryRun, overviewWords, diagrams, warnings } = refusal;
  if (layout === null) {
    if (overviewWords !== null) {
      context.process.stdout.write(`${overviewWordsLine(overviewWords)}\n`);
    }
    writePreviews?.(problems.map((problem) => describeProblem(problem)));
    writeDeprecations(context, warnings);
    // Name the *draft*. The output path is not a candidate here — nothing was written, and
    // an earlier version of this message printed a timestamped path that never existed,
    // sending the agent to look for a file no run had ever created.
    const lines =
      located === undefined
        ? problems.map((problem) => `  - ${shownField(describeProblem(problem))}`)
        : located.map((problem) => locatedLine(problem));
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
      ...(located === undefined ? {} : { located }),
      overviewWords,
      diagrams,
      warnings,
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
  // `reviewFileName` spells the JSON name the managed dir has always held; the stem before that
  // suffix is the name, and the form decides the suffix.
  const name = reviewFileName(range.repoPath, range.base, range.head, stamp);
  const stem = name.slice(0, name.length - REVIEW_EXTENSION.length);
  return resolve(
    context.cwd,
    join(reviewsDir(context.env, context.home), `${stem}${reviewSuffix(kind)}`),
  );
}

/** What reading the draft came to. Each arm that names the draft carries the label an error
 * message should call it by — the file's path, or `stdin`, so a refusal names what the caller
 * actually handed over.
 *
 * - `read`: a draft that parsed, for the key check and the gate.
 * - `refused`: a JSON document nested deeper than any review (the shared bound,
 *   `parseJsonDocument`). It is a review problem, exit 1, like the same file handed to `rvw
 *   check`; and it is refused here, alone, because everything after this reads the draft by
 *   recursion — the key walk, the artifact's `JSON.stringify`, zod — and a draft 100000 deep
 *   threw `RangeError` out of the command from the first of them it reached.
 * - `unreadable`: no draft to judge, a cannot-run (exit 2). */
type DraftRead =
  | {
      readonly kind: "read";
      readonly label: string;
      readonly content: EmitDraft;
      /** Keys the draft carries that the review has no place for, reported with the gate's
       * problems rather than on their own: an author fixing a draft wants every reason at once. */
      readonly keyProblems: readonly ValidationProblem[];
    }
  | { readonly kind: "refused"; readonly label: string; readonly problems: ValidationProblem[] }
  | Unreadable;

type Unreadable = { readonly kind: "unreadable"; readonly error: CliError };

/** The one seam of the process the draft is read through, so a test hands a draft in without a
 * process to capture. */
type DraftSource = Pick<LocalContext, "readStdin">;

type DraftBytes = { readonly kind: "bytes"; readonly bytes: string } | Unreadable;

/** The failure arm both draft steps share: reading the bytes and understanding them fail the
 * same way to a caller, so they carry the same code and only the sentence differs. */
function unreadable(message: string): Unreadable {
  return { kind: "unreadable", error: { code: "draftUnreadable", message } };
}

/** The draft's bytes, from the file `--draft` names or from the context's stdin when it names
 * none (or names `-`). `noFolder` is why no draft folder was read, said when stdin has nothing
 * either: the folder is the draft an agent is meant to have, so that is where the sentence points.
 *
 * The "nothing was piped" arm is the one guard worth having, and it covers both spellings of
 * stdin — the defaulted one and the explicit `-`: with a terminal on fd 0 the caller has not
 * piped anything and never will, so the command would otherwise hang on a read that can never
 * complete. Naming both ways in is more useful than blocking. It is the reading of fd 0 that
 * lives in the context (`cli/context.ts`), not this decision: the two failures arrive
 * distinguished and this is where each becomes the sentence the caller reads. */
function readDraftBytes(
  context: DraftSource,
  source: string | undefined,
  noFolder: CliError | null,
): DraftBytes {
  if (source !== undefined && source !== STDIN) {
    try {
      return { kind: "bytes", bytes: readFileSync(source, "utf8") };
    } catch (error) {
      return unreadable(`cannot read draft ${source}: ${errorMessage(error)}`);
    }
  }

  const read = context.readStdin();
  if (!read.ok) {
    if (read.reason === "failed") {
      return unreadable(`cannot read draft from stdin: ${read.message}`);
    }
    return {
      kind: "unreadable",
      error: noFolder ?? {
        code: "noDraft",
        message: "no draft on stdin: a terminal is there, and nothing was piped",
      },
    };
  }
  // An empty stdin that is not a terminal is the usual agent shell, not a malformed draft: when
  // nothing named stdin, where a draft was looked for is the sentence, as it is for a terminal.
  if (source === undefined && noFolder !== null && read.bytes.trim() === "") {
    return { kind: "unreadable", error: noFolder };
  }
  return { kind: "bytes", bytes: read.bytes };
}

/** The stderr line a written review names its draft on (the header says why it is said). */
export function draftLine(draft: string): string {
  return `draft: ${draft}`;
}

/** How a JSON draft is named to the caller: the file `--draft` named, or `stdin`. */
function draftName(source: string | undefined): string {
  return source === undefined || source === STDIN ? "stdin" : source;
}

/** Bytes → the three authored keys, or the reason there is no review to present. Two failures
 * are distinguished on purpose: `draftUnreadable` means the input was malformed, while
 * `draftEmpty` means it parsed perfectly and said nothing — a well-formed `{}` is a caller
 * asking to present a review it did not write, and silently emitting an empty artifact would
 * open a window with nothing in it. */
export function readDraft(
  context: DraftSource,
  source: string | undefined,
  noFolder: CliError | null = null,
): DraftRead {
  const read = readDraftBytes(context, source, noFolder);
  if (read.kind === "unreadable") {
    return read;
  }
  const label = draftName(source);

  const parsed = parseJsonDocument(read.bytes);
  if (!parsed.ok) {
    const problems = parsed.issues.map(problemOfIssue);
    const notJson = problems.find((problem) => problem.kind === "invalidJson");
    return notJson?.kind === "invalidJson"
      ? unreadable(`draft ${label} is not valid JSON: ${notJson.message}`)
      : { kind: "refused", label: `draft ${label}`, problems };
  }
  const json = parsed.document;
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return unreadable(
      `draft ${label} must be a JSON object with "overview", "comments", and/or "layers"`,
    );
  }

  const record = json as Record<string, unknown>;
  const { comments, layers, overview } = record as EmitDraft;
  if (comments === undefined && layers === undefined && overview === undefined) {
    return {
      kind: "unreadable",
      error: {
        code: "draftEmpty",
        message: `draft ${label} presents nothing: it needs an "overview", "comments", or "layers" — \`rvw skills present-review\` prints the authoring guide's path`,
      },
    };
  }
  return {
    kind: "read",
    label: `draft ${label}`,
    content: { comments, layers, overview },
    keyProblems: unknownDraftKeys(record),
  };
}
