import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildCommand } from "@stricli/core";
import type { ReviewLeftOut } from "../../src/shared/review-left-out";
import { writeLeftOut } from "../warnings";
import { shownField } from "../shown-text";
import { ANALYSIS_CACHE_KEY, parsePatch, type PatchFile } from "../../src/shared/diff/patch";
import { placeSpelling } from "../../src/shared/markdown";
import type { AnchorSpan, ReviewArtifact, ReviewComment } from "../../src/shared/review";
import { findingStems, namePrefix, REVIEW_JSON } from "../../src/shared/review-files/names";
import { addedFindingFiles } from "../../src/shared/review-files/write";
import { committedDiff } from "../../src/shared/node/git-diff";
import {
  carryAdditions,
  carryDeletions,
  type Carried,
  type GoneReason,
} from "../../src/tools/review-carry";
import { EXIT_READY, type LocalContext } from "../context";
import {
  checkPins,
  openDraft,
  resolveCommit,
  writeNewDraftFiles,
  type OpenedDraft,
} from "../draft";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type CliError,
  type JsonFlags,
} from "../errors";
import { capturePatch, git, reviewedDiff } from "../git";
import { resolveRef } from "../range";
import {
  readReviewForReading,
  writeUnreadable,
  type IdentifiedFinding,
  type ReadableReview,
} from "../review-findings";

// `rvw carry <earlier review> [--into <draft>]` — an earlier review's findings mapped onto the code
// as it is now, so an agent reviewing a change again starts from what was already found instead of
// from nothing. Git alone: the diff from the commit the earlier review records as reviewed to the
// current head, applied to each finding's lines by the pure core (`tools/review-carry.ts`, whose
// header says what unchanged, changed and gone mean on each side). A review that records no
// reviewed commit — a draft, or one an older rvw wrote — has nothing to carry from, and is refused.
//
// The current head is the draft's pinned head with `--into` (the commit its findings will be
// checked against), else `--head`, else HEAD of the checkout. `--into` then writes every finding
// that is not gone into the draft as new files, after the draft's own (`addedFindingFiles`: the
// ids and names `rvw add finding` would give, one after another), each placed where the carry put it, its
// body, evidence and postable byte for byte. A file is created only where none is; nothing in the
// draft is replaced. A changed finding is written too, at the lines that stand where it was,
// because re-examining it is easier beside the code than from a list; `rvw check` then says
// whether its place is still one the diff carries.
//
// This complements the app's pull request history file, which only the app can write, because
// only it has the reader's marks and GitHub's threads; `rvw` reads nothing of the app's.

type CarryFlags = JsonFlags & { readonly into?: string; readonly head?: string };

/** One finding, carried: its earlier id and comment, and what became of it. */
type CarriedFinding = {
  readonly id: string;
  readonly comment: ReviewComment;
  readonly carried: Carried;
};

/** A finding `--into` writes: the id it had, and the comment at its carried place. */
type KeptFinding = { readonly was: string; readonly comment: ReviewComment };

/** A finding `--into` wrote: the id it has in the draft, and the one it had before. */
type WrittenFinding = { readonly id: string; readonly was: string };

type CarryReport = {
  readonly ok: true;
  readonly review: string;
  readonly head: string;
  readonly findings: readonly ReportedFinding[];
  readonly into?: Into;
  /** What reading the earlier review left out, present only when it left something out. */
  readonly leftOut?: ReviewLeftOut;
};

/** One finding as `--json` gives it: its places spelled as text output spells them. */
type ReportedFinding = {
  readonly id: string;
  readonly status: Carried["status"];
  readonly from: string;
  readonly to?: string;
  readonly moved?: number;
  readonly why?: GoneReason;
};

/** With `--into`: the draft written into, and each finding written. */
type Into = { readonly draft: string; readonly written: readonly WrittenFinding[] };

/** Where the findings are carried to: a repository, its current head, and the commit the current
 * range starts from, resolved only when a deletions-side finding needs it. */
type Target = {
  readonly repo: string;
  readonly head: string;
  readonly base: () => string | null;
  readonly draft: DraftTarget | null;
};

/** The draft `--into` names: its folder, and the stems of the findings already in it. */
type DraftTarget = { readonly root: string; readonly findingStems: readonly string[] };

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
          brief: "The earlier review: a .reviewer, .reviewer.zip or .reviewer.json",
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
      writeUnreadable(this, read.path, read.lines);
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
        message: `${earlier.path} was reviewed at ${reviewedHead.slice(0, 12)}, which ${target.target.repo} does not have — run rvw carry in the review's repository (${artifact.repo}), or fetch that commit here`,
      });
      return;
    }
    const carried = carryAll(this.env, earlier.findings, artifact, reviewedHead, target.target);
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
    this.process.exitCode = EXIT_READY;
    const report: CarryReport = {
      ok: true,
      review: earlier.path,
      head: target.target.head,
      findings: carried.findings.map(({ id, comment, carried: outcome }) => ({
        id,
        status: outcome.status,
        from: placeSpelling(comment),
        ...(outcome.status === "gone" ? { why: outcome.why } : { to: placeSpelling(outcome.to) }),
        ...(outcome.status === "unchanged" ? { moved: outcome.moved } : {}),
      })),
      ...(draft === null || written === null
        ? {}
        : { into: { draft: draft.root, written: written.written } }),
      ...(earlier.leftOut === null ? {} : { leftOut: earlier.leftOut }),
    };
    if (layout === null) {
      writeLeftOut(this, earlier.leftOut);
      this.process.stdout.write(carryText(carried.findings, report.into ?? null));
    } else {
      writeJson(this, report, layout);
    }
  },
});

type Reviewed =
  | { readonly ok: true; readonly artifact: ReviewArtifact; readonly reviewedHead: string }
  | { readonly ok: false; readonly error: CliError };

/** The written review and the commit it records as reviewed, or why there is none. */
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
  const toplevel = git(context.env, context.cwd, {
    subcommand: "rev-parse",
    args: ["--show-toplevel"],
  });
  if (!toplevel.ok) {
    return { ok: false, error: { code: "gitFailed", message: toplevel.message } };
  }
  const repo = toplevel.stdout.trim();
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

/** The draft `--into` names, opened to add to, or a sentence saying what it is instead and which
 * folder to name. Resolved through symbolic links first (`/tmp` on macOS is one), since the folder
 * reader refuses a link and a draft reached through one is still a draft. */
async function intoDraft(
  cwd: string,
  into: string,
): Promise<{ ok: true; draft: OpenedDraft } | { ok: false; error: CliError }> {
  const name = "name the draft rvw init wrote, .rvw/review in the checkout";
  let root: string;
  try {
    root = realpathSync(resolve(cwd, into));
  } catch {
    return {
      ok: false,
      error: { code: "badArtifactPath", message: `--into ${into}: no such folder — ${name}` },
    };
  }
  if (!existsSync(join(root, REVIEW_JSON))) {
    return {
      ok: false,
      error: {
        code: "badArtifactPath",
        message: `--into ${into} is not a draft: it holds no ${REVIEW_JSON} — ${name}`,
      },
    };
  }
  const opened = await openDraft(root);
  if (opened.ok) {
    return opened;
  }
  switch (opened.why) {
    case "unreadable":
      return opened;
    case "noReviewJson":
      return {
        ok: false,
        error: {
          code: "badArtifactPath",
          message: `--into ${into} is not a draft: its ${REVIEW_JSON} does not read as one — ${name}`,
        },
      };
    case "written":
      return {
        ok: false,
        error: {
          code: "badArtifactPath",
          message: `--into ${into} is a written review, not a draft — rvw unpack --draft ${into} makes an editable draft of it`,
        },
      };
  }
}

type CarriedAll =
  | { readonly ok: true; readonly findings: readonly CarriedFinding[] }
  | { readonly ok: false; readonly error: CliError };

/** Every finding carried. The diff since the review is read once; the two range diffs a
 * deletions-side finding needs are read only when there is one. */
function carryAll(
  env: NodeJS.ProcessEnv,
  findings: readonly IdentifiedFinding[],
  artifact: ReviewArtifact,
  reviewedHead: string,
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

/** The review's own range (`reviewedDiff`: the patch it embeds, else its base to the reviewed commit) and the
 * current one (the same base, resolved now or pinned by the draft, to the current head). */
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

type Written =
  | { readonly ok: true; readonly written: readonly WrittenFinding[] }
  | { readonly ok: false; readonly error: CliError };

/** The findings that are not gone, written into the draft after its own findings: every file
 * named and made first, then all written or none (`writeNewDraftFiles`), never over a file that
 * is there. */
function writeInto(draft: DraftTarget, carried: readonly CarriedFinding[]): Written {
  const kept: KeptFinding[] = carried.flatMap(({ id, comment, carried: outcome }) =>
    outcome.status === "gone" ? [] : [{ was: id, comment: placedAt(comment, outcome.to) }],
  );
  const added = addedFindingFiles(
    kept.map((finding) => finding.comment),
    draft.findingStems,
  );
  if (!added.ok) {
    return {
      ok: false,
      error: {
        code: "writeFailed",
        message: `${draft.root} has a finding named ${added.after}, numbered past any next id — renumber it`,
      },
    };
  }
  const written = writeNewDraftFiles(draft.root, added.files);
  if (!written.ok) {
    return written;
  }
  return {
    ok: true,
    written: kept.map((finding, index) => ({
      id: namePrefix(added.stems[index] ?? ""),
      was: finding.was,
    })),
  };
}

/** The comment at its carried place, every other field as it was. */
function placedAt(comment: ReviewComment, to: AnchorSpan): ReviewComment {
  return { ...comment, file: to.file, side: to.side, startLine: to.startLine, endLine: to.endLine };
}

const GONE: { readonly [R in GoneReason]: string } = {
  fileDeleted: "file deleted",
  linesRemoved: "lines deleted",
  noLongerDeleted: "the change no longer deletes these lines",
  fileNotChanged: "the change no longer touches this file",
};

/** The text form: one line per finding, columns padded so the reasons read down, then one line
 * naming what `--into` wrote. */
function carryText(findings: readonly CarriedFinding[], into: Into | null): string {
  const rows = findings.map(({ id, comment, carried }) => {
    const from = placeSpelling(comment);
    const to = carried.status === "gone" ? from : placeSpelling(carried.to);
    return {
      id,
      status: carried.status,
      place: shownField(to === from ? from : `${from} → ${to}`),
      reason: reasonOf(comment, carried),
    };
  });
  const idWidth = Math.max(0, ...rows.map((row) => row.id.length));
  const placeWidth = Math.max(0, ...rows.map((row) => row.place.length));
  const lines = rows.map(
    (row) =>
      `${row.id.padEnd(idWidth)} ${row.status.padEnd(STATUS_WIDTH)}  ${row.place.padEnd(placeWidth)}  ${row.reason}`,
  );
  if (rows.length === 0) {
    lines.push("no findings to carry");
  }
  if (into !== null) {
    const { draft, written } = into;
    lines.push(
      written.length === 0
        ? `nothing written into ${draft}: every finding is gone`
        : `wrote into ${draft}: ${written.map((finding) => `${finding.id} (was ${finding.was})`).join(", ")}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/** The longest status word, so the places start in one column. */
const STATUS_WIDTH = "unchanged".length;

function reasonOf(comment: ReviewComment, carried: Carried): string {
  switch (carried.status) {
    case "unchanged": {
      const renamed = carried.to.file === comment.file ? "" : ", file renamed";
      const { moved } = carried;
      if (moved === 0) {
        return `lines untouched${renamed}`;
      }
      return `lines untouched${renamed}, moved ${moved > 0 ? "down" : "up"} ${Math.abs(moved)}`;
    }
    case "changed":
      return "lines edited since: re-examine";
    case "gone":
      return GONE[carried.why];
  }
}
