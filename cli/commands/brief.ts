import { asShowableBlock } from "../../src/shared/unshowable";
import { buildCommand } from "@stricli/core";
import type { ReviewLeftOut } from "../../src/shared/review-left-out";
import { writeLeftOut } from "../warnings";
import { commentToPrompt, promptCommentOf } from "../../src/shared/comment-prompt";
import { ANALYSIS_CACHE_KEY, filesByAnchorPath, parsePatch } from "../../src/shared/diff/patch";
import { placeSpelling } from "../../src/shared/markdown";
import { EXIT_READY, type LocalContext } from "../context";
import { pinnedPatch } from "../draft";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type CliError,
  type JsonFlags,
} from "../errors";
import { reviewedDiff } from "../git";
import { entryById } from "../entry-id";
import { readReviewForReading, writeUnreadable, type ReviewOrigin } from "../review-findings";

// `rvw brief <id> [<review>]` — one finding as a self-contained prompt for an agent that will fix
// it: the standing instructions, the place, the claim, the evidence the review recorded, and the
// code at the place. It is the app's Copy as Prompt for the same review opened at its reviewed
// head, byte for byte: the same writer (`shared/comment-prompt.ts`) over the same projection, so a
// finding handed to a fixer from the terminal and from the window reads the same. The two differ
// once the branch has moved past that commit: the app re-derives its diff at the branch's head and
// may cut other code, or mark the comment outdated, where `brief` still prints the reviewed code. That writer leaves `postable` out on purpose (it is
// written to the change's author, and a fixer acts on the finding), so `brief` does too.
//
// The code is cut from the diff the review was written against: a draft's pinned commits (held to
// its pins, as `rvw check` holds them), a written review's embedded patch, or its `base` to the
// commit it records as reviewed — not its head as it is now, which `rvw check` places at, because
// the prompt hands over the claim with the code the claim was made about, and its second rule tells
// the fixer the tree may have moved on. A written review an older rvw wrote has no reviewed commit,
// and its head is used.

type BriefFlags = JsonFlags;

type BriefReport = {
  readonly ok: true;
  readonly id: string;
  readonly place: string;
  readonly prompt: string;
  /** What reading a written review left out, present only when it left something out. */
  readonly leftOut?: ReviewLeftOut;
};

export const briefCommand = buildCommand<BriefFlags, [string, string | undefined], LocalContext>({
  docs: {
    brief: "One finding as a self-contained prompt for an agent to fix it",
    fullDescription: [
      "Prints the prompt Reviewer's Copy as Prompt writes for the finding <id> (rvw show lists the",
      "ids; a whole file name works too): how to read it, the place, the body, the evidence the",
      "review recorded, and the code at the place. The code comes from a draft's pinned commits, a",
      "review's embedded patch, or the review's base to the commit it records as reviewed, so the",
      "repository must be present unless the patch is embedded. It matches the app's prompt while",
      "the branch is still at that commit; once it moves, the app cuts the code at the branch's head",
      "and brief keeps the reviewed code. With no review, reads the draft at .rvw/review/.",
      "Exit 2 when the id names no finding, or two, when a draft's ref has moved off its pin, or when",
      "the diff cannot be read; exit 1 when the review does not read.",
    ].join("\n"),
    customUsage: ["010", "010 change.reviewer", "020 change.reviewer.json --json"],
  },
  parameters: {
    flags: {
      json: {
        kind: "boolean",
        brief: "Print { id, place, prompt } as JSON",
        optional: true,
      },
      pretty: PRETTY_FLAG,
    },
    positional: {
      kind: "tuple",
      parameters: [
        { brief: "The finding's id, as rvw show lists it", parse: String, placeholder: "id" },
        {
          brief:
            "The review: a draft folder, .reviewer, .reviewer.zip or .reviewer.json; default the draft",
          parse: String,
          placeholder: "review",
          optional: true,
        },
      ],
    },
  },
  async func(
    this: LocalContext,
    flags: BriefFlags,
    id: string,
    given: string | undefined,
  ): Promise<void> {
    const layout = jsonLayout(flags);
    const read = await readReviewForReading(this.env, this.cwd, given);
    if (read.kind === "cannotRun") {
      writeCannotRun(this, layout, read.error);
      return;
    }
    if (read.kind === "refused") {
      writeUnreadable(this, read.path, read.lines);
      return;
    }
    const { review } = read;
    const found = entryById(
      review.findings,
      (each) => each.name,
      id,
      "finding",
      review.path,
      review.unreadFindings,
    );
    if (!found.ok) {
      writeCannotRun(this, layout, found.error);
      return;
    }
    const finding = found.entry;
    const diff = reviewDiff(this.env, review.origin);
    if (!diff.ok) {
      writeCannotRun(this, layout, diff.error);
      return;
    }
    const { comment } = finding;
    const file = filesByAnchorPath(parsePatch(diff.patch, ANALYSIS_CACHE_KEY)).get(comment.file);
    const prompt = commentToPrompt(promptCommentOf(comment, file ?? null, diff.frozen, null));
    this.process.exitCode = EXIT_READY;
    if (layout === null) {
      writeLeftOut(this, review.leftOut);
      // Scrubbed for the terminal it may print to (`cli/shown-text.ts`); `--json` carries the
      // prompt exact, byte for byte the app's.
      this.process.stdout.write(asShowableBlock(prompt));
    } else {
      const report: BriefReport = {
        ok: true,
        id: finding.id,
        place: placeSpelling(comment),
        prompt,
        ...(review.leftOut === null ? {} : { leftOut: review.leftOut }),
      };
      writeJson(this, report, layout);
    }
  },
});

/** The diff a review's findings were written against, and whether it is frozen (embedded, so
 * every anchor places, as the app reads it): a draft's pins, or a written review's reviewed diff. */
type ReviewDiff =
  | { readonly ok: true; readonly patch: string; readonly frozen: boolean }
  | { readonly ok: false; readonly error: CliError };

function reviewDiff(env: NodeJS.ProcessEnv, origin: ReviewOrigin): ReviewDiff {
  if (origin.form === "draft") {
    const pinned = pinnedPatch(env, origin.reviewJson);
    return pinned.ok ? { ok: true, patch: pinned.patch, frozen: false } : pinned;
  }
  const diff = reviewedDiff(env, origin.artifact, origin.artifact.repo);
  return diff.ok ? diff : { ok: false, error: { code: "gitFailed", message: diff.message } };
}
