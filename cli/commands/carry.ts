import { buildCommand } from "@stricli/core";
import type { ReviewLeftOut } from "../../src/shared/review-left-out";
import { writeLeftOut } from "../warnings";
import { ANALYSIS_CACHE_KEY, parsePatch, type PatchFile } from "../../src/shared/diff/patch";
import { placeSpelling } from "../../src/shared/markdown";
import type { ReviewArtifact } from "../../src/shared/review";
import { findingStems } from "../../src/shared/review-files/names";
import { committedDiff } from "../../src/shared/node/git-diff";
import {
  carryAdditions,
  carryDeletions,
  type Carried,
  type GoneReason,
} from "../../src/tools/review-carry";
import { EXIT_READY, type LocalContext } from "../context";
import { intoDraft, writeInto, type DraftTarget } from "../carry-into";
import { carryText, type CarriedFinding, type Into } from "../carry-text";
import { checkPins, resolveCommit } from "../draft-pins";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type CliError,
  type JsonFlags,
  type JsonLayout,
} from "../errors";
import { capturePatch, git, reviewedDiff, shortSha, toplevel } from "../git";
import { resolveRef } from "../range";
import {
  readReviewForReading,
  writeUnreadable,
  type IdentifiedFinding,
  type ReadableReview,
} from "../review-findings";

type CarryFlags = JsonFlags & { readonly into?: string; readonly head?: string };

type CarryReport = {
  readonly ok: true;
  readonly review: string;
  readonly head: string;
  readonly findings: readonly ReportedFinding[];
  readonly into?: Into;
  readonly leftOut?: ReviewLeftOut;
};

type ReportedFinding = {
  readonly id: string;
  readonly status: Carried["status"];
  readonly from: string;
  readonly to?: string;
  readonly moved?: number;
  readonly why?: GoneReason;
};

type Target = {
  readonly repo: string;
  readonly head: string;
  readonly base: () => string | null;
  readonly draft: DraftTarget | null;
};

export const carryCommand = buildCommand<CarryFlags, [string], LocalContext>({
  docs: {
    brief: "An earlier review's findings mapped onto the current head (--into writes them)",
    fullDescription: [
      "For each finding of the earlier review, one line: unchanged (its lines are untouched, maybe",
      "moved: old place -> new place), changed (some of its lines were edited since: re-examine), or",
      "gone (its file was deleted, or its lines were). Read from git alone: the diff from the commit",
      "the review records as reviewed to the current head, which is the draft's pinned head with",
      "--into, else --head, else HEAD. A deletions-side finding is read off the review's range and the",
      "current one instead: unchanged while the change still deletes its lines.",
      "--into <draft> writes every finding that is not gone into the draft as new files after its",
      "own, at the place it was carried to, body, evidence and postable unchanged; nothing in the",
      "draft is replaced. Then rvw check.",
      "Exit 2 when the review records no reviewed commit (a draft, or one an older rvw wrote), when a",
      "commit cannot be resolved or diffed, or when a file cannot be written; exit 1 when the review",
      "does not read.",
    ].join("\n"),
    customUsage: [
      "~/.rvw/reviews/old.reviewer",
      "old.reviewer.zip --head feature",
      "old.reviewer --into .rvw/review",
    ],
  },
  parameters: {
    flags: {
      into: {
        kind: "parsed",
        placeholder: "draft",
        parse: String,
        brief: "Write the findings that are not gone into this draft folder",
        optional: true,
      },
      head: {
        kind: "parsed",
        placeholder: "rev",
        parse: String,
        brief: "The commit to carry onto (default HEAD; with --into, the draft's pinned head)",
        optional: true,
      },
      json: { kind: "boolean", brief: "Print each finding's carry as JSON", optional: true },
      pretty: PRETTY_FLAG,
    },
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "The earlier review: a .reviewer or .reviewer.zip",
          parse: String,
          placeholder: "review",
        },
      ],
    },
  },
  async func(this: LocalContext, flags: CarryFlags, given: string): Promise<void> {
    const layout = jsonLayout(flags);
    if (flags.into !== undefined && flags.head !== undefined) {
      writeCannotRun(this, layout, {
        code: "flagConflict",
        message: "--into carries onto the draft's pinned head — drop --head",
      });
      return;
    }
    const read = await readReviewForReading(this.env, this.cwd, given);
    if (read.kind === "cannotRun") {
      writeCannotRun(this, layout, read.error);
      return;
    }
    if (read.kind === "refused") {
      writeUnreadable(this, read.path, read.located);
      return;
    }
    const earlier = read.review;
    const reviewed = reviewedOf(earlier);
    if (!reviewed.ok) {
      writeCannotRun(this, layout, reviewed.error);
      return;
    }
    const { artifact, reviewedHead } = reviewed;
    const target = await targetOf(this, flags, artifact);
    if (!target.ok) {
      writeCannotRun(this, layout, target.error);
      return;
    }
    if (resolveCommit(this.env, target.target.repo, reviewedHead) === null) {
      writeCannotRun(this, layout, {
        code: "badRef",
        message: `${earlier.path} was reviewed at ${shortSha(reviewedHead)}, which ${target.target.repo} does not have — run rvw carry in the review's repository (${artifact.repo}), or fetch that commit here`,
      });
      return;
    }
    const carried = carryAll(this.env, earlier.findings, reviewed, target.target);
    if (!carried.ok) {
      writeCannotRun(this, layout, carried.error);
      return;
    }
    const { draft } = target.target;
    const written = draft === null ? null : writeInto(draft, carried.findings);
    if (written !== null && !written.ok) {
      writeCannotRun(this, layout, written.error);
      return;
    }
    const into =
      draft === null || written === null ? null : { draft: draft.root, written: written.written };
    reportCarry(this, layout, {
      earlier,
      head: target.target.head,
      findings: carried.findings,
      into,
    });
  },
});

type ReviewedAt = { readonly artifact: ReviewArtifact; readonly reviewedHead: string };

type CarryDone = {
  readonly earlier: ReadableReview;
  readonly head: string;
  readonly findings: readonly CarriedFinding[];
  readonly into: Into | null;
};

function reportCarry(context: LocalContext, layout: JsonLayout | null, done: CarryDone): void {
  const { earlier, into } = done;
  context.process.exitCode = EXIT_READY;
  if (layout === null) {
    writeLeftOut(context, earlier.leftOut);
    context.process.stdout.write(carryText(done.findings, into));
    return;
  }
  const report: CarryReport = {
    ok: true,
    review: earlier.path,
    head: done.head,
    findings: done.findings.map(({ id, comment, carried: outcome }) => ({
      id,
      status: outcome.status,
      from: placeSpelling(comment),
      ...(outcome.status === "gone" ? { why: outcome.why } : { to: placeSpelling(outcome.to) }),
      ...(outcome.status === "unchanged" ? { moved: outcome.moved } : {}),
    })),
    ...(into === null ? {} : { into }),
    ...(earlier.leftOut === null ? {} : { leftOut: earlier.leftOut }),
  };
  writeJson(context, report, layout);
}

type Reviewed =
  | ({ readonly ok: true } & ReviewedAt)
  | { readonly ok: false; readonly error: CliError };

function reviewedOf(review: ReadableReview): Reviewed {
  const { origin } = review;
  if (origin.form === "draft") {
    return {
      ok: false,
      error: {
        code: "noReviewedHead",
        message: `${review.path} is a draft, which records no reviewed commit — carry the review rvw emit wrote from it`,
      },
    };
  }
  const { reviewedHead } = origin.artifact;
  if (reviewedHead === undefined) {
    return {
      ok: false,
      error: {
        code: "noReviewedHead",
        message: `${review.path} records no reviewed commit (an older rvw wrote it), so there is nothing to carry its lines from`,
      },
    };
  }
  return { ok: true, artifact: origin.artifact, reviewedHead };
}

type TargetRead =
  | { readonly ok: true; readonly target: Target }
  | { readonly ok: false; readonly error: CliError };

async function targetOf(
  context: LocalContext,
  flags: CarryFlags,
  artifact: ReviewArtifact,
): Promise<TargetRead> {
  if (flags.into !== undefined) {
    const opened = await intoDraft(context.cwd, flags.into);
    if (!opened.ok) {
      return opened;
    }
    const { draft } = opened;
    const pins = checkPins(context.env, draft.reviewJson);
    if (!pins.ok) {
      return pins;
    }
    return {
      ok: true,
      target: {
        repo: draft.reviewJson.repo,
        head: pins.head,
        base: () => pins.base,
        draft: { root: draft.root, findingStems: findingStems(draft.files.keys()) },
      },
    };
  }
  const top = toplevel(context.env, context.cwd);
  if (!top.ok) {
    return { ok: false, error: { code: "gitFailed", message: top.message } };
  }
  const repo = top.path;
  const head = resolveRef(context.env, repo, "--head", flags.head ?? "HEAD");
  if (!head.ok) {
    return head;
  }
  return {
    ok: true,
    target: {
      repo,
      head: head.sha,
      base: () => resolveCommit(context.env, repo, artifact.base),
      draft: null,
    },
  };
}

type CarriedAll =
  | { readonly ok: true; readonly findings: readonly CarriedFinding[] }
  | { readonly ok: false; readonly error: CliError };

function carryAll(
  env: NodeJS.ProcessEnv,
  findings: readonly IdentifiedFinding[],
  { artifact, reviewedHead }: ReviewedAt,
  target: Target,
): CarriedAll {
  const since = git(env, target.repo, committedDiff([reviewedHead, target.head]));
  if (!since.ok) {
    return { ok: false, error: { code: "gitFailed", message: since.message } };
  }
  const sinceFiles = parsePatch(since.stdout, ANALYSIS_CACHE_KEY);
  let ranges: { readonly earlier: PatchFile[]; readonly current: PatchFile[] } | null = null;
  if (findings.some((finding) => finding.comment.side === "deletions")) {
    const read = rangeDiffs(env, artifact, target);
    if (!read.ok) {
      return read;
    }
    ranges = read.ranges;
  }
  return {
    ok: true,
    findings: findings.map(({ id, comment }) => ({
      id,
      comment,
      carried:
        comment.side === "deletions" && ranges !== null
          ? carryDeletions(comment, ranges.earlier, ranges.current)
          : carryAdditions(comment, sinceFiles),
    })),
  };
}

type RangeDiffs =
  | {
      readonly ok: true;
      readonly ranges: { readonly earlier: PatchFile[]; readonly current: PatchFile[] };
    }
  | { readonly ok: false; readonly error: CliError };

function rangeDiffs(env: NodeJS.ProcessEnv, artifact: ReviewArtifact, target: Target): RangeDiffs {
  const earlier = reviewedDiff(env, artifact, target.repo);
  if (!earlier.ok) {
    return { ok: false, error: { code: "gitFailed", message: earlier.message } };
  }
  const base = target.base();
  if (base === null) {
    return {
      ok: false,
      error: {
        code: "badRef",
        message: `the review's base ${artifact.base} names no commit in ${target.repo} now, so its deletions-side findings cannot be carried`,
      },
    };
  }
  const current = capturePatch(env, target.repo, base, target.head);
  if (!current.ok) {
    return { ok: false, error: { code: "gitFailed", message: current.message } };
  }
  return {
    ok: true,
    ranges: {
      earlier: parsePatch(earlier.patch, ANALYSIS_CACHE_KEY),
      current: parsePatch(current.patch, ANALYSIS_CACHE_KEY),
    },
  };
}
