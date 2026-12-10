import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  problemOfIssue,
  type ValidationProblem,
} from "../../src/tools/review-validator";
import {
  coverageOfPatch,
  layerExtentsOf,
  type CoverageReport,
} from "../../src/tools/review-coverage";
import { parseJsonDocument, type ReviewArtifact } from "../../src/shared/review";
import {
  emitCoverageLines,
  emitCoverageSummary,
  type EmitCoverageSummary,
} from "../coverage-report";
import { unknownDraftKeys, withoutDuplicates } from "../draft-keys";
import { capturePatch } from "../git";
import { launchReviewer } from "../launch";
import { resolveRange, type ResolvedRange } from "../range";
import { readPullRequestArg, resolvePullRequest } from "../pull-request";
import { REVIEW_EXTENSION, reviewFileName, reviewsDir } from "../../src/shared/node/reviews-dir";
import { EXIT_PROBLEMS, EXIT_READY, type LocalContext } from "../context";
import { writeCannotRun, writeJson, type CliError } from "../errors";

// `rvw emit` — the one authoring verb, and the whole of "present this review". The calling
// agent has already done the review; everything this command asks of it beyond the findings
// themselves is friction, so everything that can be worked out is worked out:
//
//   - `--repo`/`--base`/`--head` default to the range the caller is standing in (`cli/range.ts`),
//     and the resolved three are echoed back so an auto-detected range is never silent;
//   - `--draft` defaults to **stdin**, because an agent holds its draft in memory and writing a
//     temp file into the repo it just reviewed is noise it then has to clean up;
//   - the artifact is **opened** on a clean write, so presenting a review is one call and there
//     is no path to capture and thread into a second one. `--no-open` is for a caller that
//     wants the file and not the window.
//
// What has not moved is the gate: the range's patch is captured through the shared runner, the
// draft is folded in, and the pure `emitReviewArtifact` proves every anchor places against that
// diff before a byte reaches disk. A refused draft is not a bad file, it is no file. On a clean
// pass the artifact is refs-only (no embedded patch) and lands in rvw's managed reviews dir
// unless `--out` says otherwise — never in the repo being reviewed. `--embed-patch` is the one
// exception, for the one case refs cannot serve: a review emitted somewhere the reader is not.
// It costs the reader nothing — the app prefers the checkout whenever it has one and reads the
// embedded diff only where it does not (`shared/review.ts`, `pinReview`) — so the help text must
// not warn that an embedded review is frozen; that was true once and is the sentence task 09
// removed.
//
// `--pr` says the review is of a pull request, by URL, `owner/repo#123` or bare number (whose
// owner and repo come from `origin` — `cli/pull-request.ts`). It is recorded on the artifact
// and echoed back like the range, because a bare number completed from a remote is another
// decision made on the caller's behalf. It also asks for one informational line: how many
// comments carry no `postable`, the text the reader would post to the PR. That count is never
// a problem and never moves the exit code — a reader may not mean to post every finding — so
// it rides stdout with the other lines that describe what was written, and under `--json` it
// is a field of the success document rather than prose beside it. Without `--pr` the line
// turns round: comments that *do* carry `postable` on a review naming no pull request are
// counted, because the app links and posts that text only for the pull request `--pr` records,
// and an agent that wrote it for a PR and forgot the flag otherwise hears about it from nobody.
//
// The draft is held to its keys before the gate runs (`cli/draft-keys.ts`): a key the review has
// no place for — a misspelt `"layer"`, a comment's `"suggestion"` — is a review problem located
// like any other, never a silent drop. And a clean write of a review with layers says how much
// of the diff those layers cover (`cli/coverage-report.ts`), because emit is the last moment the
// author can still close a gap. Informational, like the postable count: it never moves the exit.
//
// Exit 2 = the shell could not run (bad flags, unresolvable ref, git failure, unreadable or
// empty draft, unwritable out); exit 1 = it ran and the gate refused (nothing written, each
// problem located); exit 0 = the artifact is written. A launch that fails *after* a clean write
// is still exit 0: the artifact is real, the window is not, and the caller is told which.

/** What `--json` reports. The success arm carries the resolved range as well as the path,
 * because the range is a decision this command made on the caller's behalf and a caller that
 * opted into JSON should not have to re-derive it. `opened` says whether the app was actually
 * asked to show it — false on `--no-open`, and false when the launch failed. */
type EmitOutcome =
  | {
      readonly ok: true;
      readonly out: string;
      readonly repo: string;
      readonly base: string;
      /** The ref a defaulted `base` is the fork point with (`origin/main`); null when `--base`
       * was given. `base` itself is the sha either way. */
      readonly baseFrom: string | null;
      readonly head: string;
      readonly opened: boolean;
      /** Whether the diff rode along, so a CI job can assert it got the portable form
       * rather than discovering on the reader's machine that it did not. */
      readonly embedded: boolean;
      /** The pull request recorded, completed from `origin` when `--pr` was a bare number;
       * null without `--pr`. */
      readonly pr: PullRequest | null;
      /** How many comments carry no `postable` — counted only for a review of a pull
       * request, where that text is what the reader would post; null without `--pr`. */
      readonly withoutPostable: number | null;
      /** How many comments carry `postable` on a review with no `--pr` — text for an author the
       * app cannot link to or post anywhere; null with `--pr`, where `withoutPostable` reports
       * the opposite gap instead. */
      readonly postableWithoutPr: number | null;
      /** How much of the diff the layers cover, and which files have a gap; null for a review
       * with no layers, which has no coverage story to tell. */
      readonly coverage: EmitCoverageSummary | null;
    }
  | { readonly ok: false; readonly problems: readonly ValidationProblem[] };

type EmitFlags = {
  readonly repo?: string;
  readonly base?: string;
  readonly head?: string;
  readonly draft?: string;
  readonly out?: string;
  readonly open: boolean;
  readonly embedPatch?: boolean;
  readonly pr?: string;
  readonly json?: boolean;
};

/** The keys of an authored draft, and the *only* ones: `emit` supplies `repo`/`base`/`head`
 * itself, so a draft that carries them is carrying decisions it does not own. All three stay
 * `unknown` — untrusted hand-authored content the single `emitReviewArtifact` authority
 * schema-checks (parse-don't-trust); a shape check here would be a drifting duplicate of
 * `ReviewArtifact`. `keyProblems` is the one check that *is* here, because it is about what the
 * schema deliberately lets through (`cli/draft-keys.ts`). */
type EmitDraft = { comments?: unknown; layers?: unknown; overview?: unknown };

/** stdin as a draft source, spelled the way every other tool spells it. Also the value
 * `--draft` takes when the caller wants to be explicit about piping. */
const STDIN = "-";

export const emitCommand = buildCommand<EmitFlags, [], LocalContext>({
  docs: {
    brief:
      "Present a review: gate the draft against the range's diff, write it, open it (--no-open to only write)",
    fullDescription: [
      "Resolves the range (each of --repo/--base/--head defaults to the repo you are standing",
      "in), captures its byte-stable patch, folds in the draft's overview/comments/layers, and",
      "gates the assembled artifact through the same pure validator the app anchors with —",
      "every anchor proven to place against that diff, every description link proven to resolve",
      "— before writing any bytes. On a clean pass it writes a refs-only artifact (no embedded",
      "patch, so the branch must remain available) and hands it to the installed Reviewer;",
      "--no-open writes it and stops. --embed-patch carries the diff inside the artifact so it",
      "opens on a machine without the repo (CI, a remote box); the app still reads from the",
      "checkout wherever it has one and falls back to the embedded diff only where it does not.",
      "Name branches on --base/--head: a local branch is recorded as written and the review",
      "follows it, while a tag, HEAD, a rev expression or a sha is pinned to the commit it named.",
      "The draft is read from stdin unless --draft names a file, and its only keys are overview,",
      "comments, and layers — at least one of which must be present, and layers (the reading order",
      "the app tours the diff in) unless the review was asked for as comments alone.",
      "--pr records the pull request the review is of — its URL, owner/repo#123, or its number,",
      "whose owner/repo come from the origin remote — so the app can link each comment to its",
      "lines on GitHub. Nothing is looked up online. A bare number resolves against origin, so in a",
      "fork workflow (origin is your fork) pass owner/repo#123 or the URL instead.",
      "--out is optional and must end .reviewer.json; without it the artifact lands in rvw's",
      "managed reviews dir (~/.rvw/reviews, or $RVW_HOME/reviews) rather than the repo.",
      "The default range is committed history only: head is the checked-out branch, and base is",
      "its fork point with the branch's upstream — skipped when that is the branch's own pushed",
      "copy (origin/<branch>) — else with the default branch (origin/HEAD, main, master). The ref",
      "it was measured from is echoed (baseFrom under --json). To review against what you",
      "reviewed against, pass --base. Uncommitted edits are never in the range.",
      'A key the draft has no place for (a typo like "layer", an extra comment field) is refused.',
      "With layers, a clean write also reports which changed lines no layer covers.",
      "Exit 0 when written (even if the launch failed — the file is real either way); 1 when the",
      "gate refused, nothing written and each problem located; 2 when the shell could not run.",
      "What to write in the draft: `rvw skills present-review` prints the authoring guide's path.",
    ].join("\n"),
    customUsage: [
      "< draft.json",
      "--draft draft.json",
      "--base main --draft draft.json --json",
      "--repo . --base main --head feature --draft draft.json --no-open --out change.reviewer.json",
      "--base main --embed-patch --no-open --out review.reviewer.json",
      "--pr https://github.com/owner/repo/pull/123 < draft.json",
      "--pr 123 < draft.json",
    ],
  },
  parameters: {
    flags: {
      repo: {
        kind: "parsed",
        placeholder: "path",
        parse: String,
        brief: "Path to the target git repo; default the cwd's work-tree toplevel",
        optional: true,
      },
      base: {
        kind: "parsed",
        placeholder: "ref",
        parse: String,
        brief:
          "Range base — a branch where one fits (recorded as written); default the fork point (echoed)",
        optional: true,
      },
      head: {
        kind: "parsed",
        placeholder: "ref",
        parse: String,
        brief:
          "Range head — a branch where one fits (recorded as written); default the branch you are on",
        optional: true,
      },
      draft: {
        kind: "parsed",
        placeholder: "file",
        parse: String,
        brief: "Draft JSON ({ overview?, comments?, layers? }); default stdin, `-` for stdin",
        optional: true,
      },
      out: {
        kind: "parsed",
        placeholder: "file",
        parse: String,
        brief:
          "Where to write the artifact (must end .reviewer.json); default ~/.rvw/reviews/<derived>",
        optional: true,
      },
      open: {
        kind: "boolean",
        brief: "Open the written artifact in Reviewer (--no-open to just write it)",
        default: true,
      },
      embedPatch: {
        kind: "boolean",
        brief: "Carry the diff in the artifact so it opens without the repo (CI handoff)",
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
    },
    positional: { kind: "tuple", parameters: [] },
  },
  func(this: LocalContext, flags: EmitFlags): void {
    // A given --out is checked before anything else: an artifact the app cannot open is a usage
    // error, not work to do — surface it before reading a draft or capturing a diff we would
    // discard. An omitted --out needs no check: the default path is derived correct by
    // construction.
    if (flags.out !== undefined && !flags.out.endsWith(REVIEW_EXTENSION)) {
      writeCannotRun(this, flags.json, {
        code: "badArtifactPath",
        message: `--out must end with ${REVIEW_EXTENSION} so the artifact can be opened`,
      });
      return;
    }

    // The same for `--pr`'s spelling: a value that names no pull request is a typo in the call.
    // Completing a bare number from `origin` has to wait for the range to say which repo.
    const prArg = flags.pr === undefined ? null : readPullRequestArg(flags.pr);
    if (prArg !== null && !prArg.ok) {
      writeCannotRun(this, flags.json, prArg.error);
      return;
    }

    // The draft is read before git runs, because "you gave me nothing to present" is a fact
    // about the call and costs no spawn to establish. So is a draft too deep to read, and
    // nothing after this could read it.
    const draft = readDraft(this, flags.draft);
    if (draft.kind === "unreadable") {
      writeCannotRun(this, flags.json, draft.error);
      return;
    }
    if (draft.kind === "refused") {
      writeRefusal(this, flags.json, draft.label, draft.problems);
      return;
    }

    const resolved = resolveRange(this.env, flags, this.cwd);
    if (!resolved.ok) {
      writeCannotRun(this, flags.json, resolved.error);
      return;
    }
    const { repoPath, base, head, headSha, baseFrom } = resolved.range;

    const prResolved = prArg === null ? null : resolvePullRequest(this.env, repoPath, prArg.arg);
    if (prResolved !== null && !prResolved.ok) {
      writeCannotRun(this, flags.json, prResolved.error);
      return;
    }
    const pr = prResolved === null ? null : prResolved.pr;

    const capture = capturePatch(this.env, repoPath, base, head);
    if (!capture.ok) {
      writeCannotRun(this, flags.json, { code: "gitFailed", message: capture.message });
      return;
    }

    const out = outPathFor(this, flags.out, resolved.range, Date.now());

    const result = emitReviewArtifact({
      repo: repoPath,
      base,
      head,
      reviewedHead: headSha,
      ...(pr === null ? {} : { pr }),
      patch: capture.patch,
      embedPatch: flags.embedPatch === true,
      comments: draft.content.comments,
      layers: draft.content.layers,
      overview: draft.content.overview,
    });

    const problems = result.ok
      ? [...draft.keyProblems]
      : withoutDuplicates(draft.keyProblems, result.problems);
    if (!result.ok || problems.length > 0) {
      writeRefusal(this, flags.json, draft.label, problems);
      return;
    }

    try {
      // rvw owns the default reviews dir, so it creates it; a given --out's parent is the
      // caller's to have made (mkdir'ing it would be creating dirs they did not ask for).
      if (flags.out === undefined) {
        mkdirSync(dirname(out), { recursive: true });
      }
      writeFileSync(out, result.bytes);
    } catch (error) {
      writeCannotRun(this, flags.json, {
        code: "writeFailed",
        message: `cannot write ${out}: ${errorMessage(error)}`,
      });
      return;
    }

    // Past this point the artifact exists, so nothing below may change the exit code. A launch
    // that fails is reported and then let go: the review is on disk and `rvw open` can retry it.
    let opened = false;
    if (flags.open) {
      const launched = launchReviewer(this.platform, out);
      if (launched.ok) {
        opened = true;
      } else {
        this.process.stderr.write(`${launched.message}\n`);
        this.process.stderr.write(`the artifact is written — retry with: rvw open ${out}\n`);
      }
    }

    // An empty range cannot carry a diff, so `--embed-patch` over one silently produces the
    // refs-only file it was asked not to. Report what was written, never what was requested.
    const embedded = flags.embedPatch === true && capture.patch.length > 0;
    const gap = pr === null ? null : postableGap(result.artifact);
    const unlinked = pr === null ? postableGap(result.artifact) : null;
    const coverage = layerCoverage(result.artifact.layers, capture.patch);

    if (flags.json === true) {
      const outcome: EmitOutcome = {
        ok: true,
        out,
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
      };
      writeJson(this, outcome);
    } else {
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
      this.process.stdout.write(`${out}: written — every anchor places, every link resolves\n`);
      if (embedded) {
        this.process.stdout.write(`the diff is embedded — this artifact opens without the repo\n`);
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
      if (opened) {
        this.process.stdout.write(`opening ${out} in Reviewer\n`);
      }
    }
    this.process.exitCode = EXIT_READY;
  },
});

/** A draft the gate refused, or one too deep to read: every problem, nothing written, exit 1. */
function writeRefusal(
  context: LocalContext,
  json: boolean | undefined,
  label: string,
  problems: readonly ValidationProblem[],
): void {
  if (json === true) {
    const outcome: EmitOutcome = { ok: false, problems };
    writeJson(context, outcome);
  } else {
    // Name the *draft*. The output path is not a candidate here — nothing was written, and
    // an earlier version of this message printed a timestamped path that never existed,
    // sending the agent to look for a file no run had ever created.
    context.process.stderr.write(
      `${label} refused: ${problems.length} problem(s) — nothing written\n`,
    );
    for (const problem of problems) {
      context.process.stderr.write(`  - ${describeProblem(problem)}\n`);
    }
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

/** Where the artifact lands: the given `--out`, or a unique name in rvw's managed reviews dir
 * when none was given. Resolved absolute — against the caller's cwd, the same directory their
 * shell would have resolved a relative `--out` against — because that is what the launcher
 * requires: an `open` launch does not control the working directory a relative path would
 * resolve against. The default's two halves are the context's too (`$RVW_HOME`, else
 * `~/.rvw/reviews` under `home`) and `stamp` is the command's `Date.now()`, so where an
 * `--out`-less emit writes is proven without a repo to emit from. */
export function outPathFor(
  context: LocalContext,
  out: string | undefined,
  range: ResolvedRange,
  stamp: number,
): string {
  return resolve(
    context.cwd,
    out ??
      join(
        reviewsDir(context.env, context.home),
        reviewFileName(range.repoPath, range.base, range.head, stamp),
      ),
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
 * none (or names `-`).
 *
 * The "nothing was piped" arm is the one guard worth having, and it covers both spellings of
 * stdin — the defaulted one and the explicit `-`: with a terminal on fd 0 the caller has not
 * piped anything and never will, so the command would otherwise hang on a read that can never
 * complete. Naming both ways in is more useful than blocking. It is the reading of fd 0 that
 * lives in the context (`cli/context.ts`), not this decision: the two failures arrive
 * distinguished and this is where each becomes the sentence the caller reads. */
function readDraftBytes(context: DraftSource, source: string | undefined): DraftBytes {
  if (source !== undefined && source !== STDIN) {
    try {
      return { kind: "bytes", bytes: readFileSync(source, "utf8") };
    } catch (error) {
      return unreadable(`cannot read draft ${source}: ${errorMessage(error)}`);
    }
  }

  const read = context.readStdin();
  if (read.ok) {
    return { kind: "bytes", bytes: read.bytes };
  }
  return unreadable(
    read.reason === "tty"
      ? "no draft: pass --draft <file>, or pipe the draft JSON on stdin"
      : `cannot read draft from stdin: ${read.message}`,
  );
}

/** Bytes → the three authored keys, or the reason there is no review to present. Two failures
 * are distinguished on purpose: `draftUnreadable` means the input was malformed, while
 * `draftEmpty` means it parsed perfectly and said nothing — a well-formed `{}` is a caller
 * asking to present a review it did not write, and silently emitting an empty artifact would
 * open a window with nothing in it. */
export function readDraft(context: DraftSource, source: string | undefined): DraftRead {
  const read = readDraftBytes(context, source);
  if (read.kind === "unreadable") {
    return read;
  }
  const label = source === undefined || source === STDIN ? "stdin" : source;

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
