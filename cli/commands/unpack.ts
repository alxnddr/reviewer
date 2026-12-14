import { join, resolve } from "node:path";
import { buildCommand } from "@stricli/core";
import type { ReviewArtifact } from "../../src/shared/review";
import type { ReviewLeftOut } from "../../src/shared/review-left-out";
import { PATCH_DIFF, REVIEW_JSON, type ReviewFiles } from "../../src/shared/review-files/names";
import { reviewFromFiles } from "../../src/shared/review-files/read";
import { REVIEW_FORMAT, type DraftReviewJson } from "../../src/shared/review-files/review-json";
import { encodeText } from "../../src/shared/review-files/text";
import { filesOfArtifact } from "../../src/shared/review-files/write";
import { reviewKindOf, reviewSuffix } from "../../src/shared/review-kind";
import { readReviewSource } from "../../src/shared/node/review-store/read";
import { writeReviewFolder } from "../../src/shared/node/review-store/write";
import { EXIT_PROBLEMS, EXIT_READY, type LocalContext } from "../context";
import { draftReviewJsonText, excludeDrafts, resolveCommit, writeDraftFolder } from "../draft";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type CliError,
  type JsonFlags,
  type JsonLayout,
} from "../errors";
import { git } from "../git";
import { locatedFileProblem, locatedLine, type LocatedProblem } from "../located";
import { DRAFT_DIR, outInsideReview, sourceError } from "../review-source";
import { writeLeftOut } from "../warnings";
import { writtenOrError } from "./emit";

// `rvw unpack` — a review as files to read or edit:
//
//   - a `.reviewer.zip` → the folder it holds, byte for byte, digest and all;
//   - either form with `--draft` → an editable draft at `.rvw/review/` in the checkout, pinned
//     where the review was written (its `reviewedHead`, else where its head is now), so the
//     findings can be worked on and emitted again. A draft holds no `patch.diff`: it is emitted
//     against the repository.
//
// A destination that exists is refused, never replaced.

type UnpackFlags = JsonFlags & { readonly out?: string; readonly draft?: boolean };

type UnpackReport = {
  readonly ok: true;
  readonly out: string;
  readonly draft: boolean;
  /** A draft's pins; null for a folder. */
  readonly pinned: DraftReviewJson["pinned"] | null;
  /** What the tolerant read dropped; null when nothing was. */
  readonly leftOut: ReviewLeftOut | null;
};

export const unpackCommand = buildCommand<UnpackFlags, [string], LocalContext>({
  docs: {
    brief: "A .reviewer.zip as a .reviewer folder; --draft to edit any review again",
    fullDescription: [
      "Writes x.reviewer beside x.reviewer.zip (its files as they are), or where --out names.",
      "--draft writes an editable draft at .rvw/review/ in the checkout instead (or at --out), from",
      "a .reviewer or a .reviewer.zip, pinned where the review was written: its reviewedHead, else the",
      "commit its head names now. Then rvw check, and rvw emit when it passes; a draft whose head has",
      "moved since is refused by both until rvw init --repin.",
      "An existing destination is refused (exit 2). Exit 1 when --draft cannot read the review,",
      "each problem located in its file; a key or file this rvw does not know is left out and named.",
    ].join("\n"),
    customUsage: [
      "change.reviewer.zip --out ~/reviews/change.reviewer",
      "~/.rvw/reviews/change.reviewer --draft",
    ],
  },
  parameters: {
    flags: {
      out: {
        kind: "parsed",
        placeholder: "path",
        parse: String,
        brief: "Where to write: a .reviewer folder, or with --draft any folder",
        optional: true,
      },
      draft: {
        kind: "boolean",
        brief: "Write an editable draft at .rvw/review/ in the checkout",
        optional: true,
      },
      json: { kind: "boolean", brief: "Report what was written as JSON on stdout", optional: true },
      pretty: PRETTY_FLAG,
    },
    positional: {
      kind: "tuple",
      parameters: [
        {
          brief: "The review: a .reviewer.zip, or with --draft a .reviewer",
          parse: String,
          placeholder: "review",
        },
      ],
    },
  },
  async func(this: LocalContext, flags: UnpackFlags, given: string): Promise<void> {
    const layout = jsonLayout(flags);
    const path = resolve(this.cwd, given);
    const kind = reviewKindOf(path);
    const draft = flags.draft === true;
    if (kind === null || (kind === "folder" && !draft)) {
      writeCannotRun(this, layout, {
        code: "badArtifactPath",
        message:
          kind === null
            ? `${path} is not a review: name a .reviewer.zip, or with --draft a .reviewer`
            : `${path} is a folder already — --draft makes an editable draft of it, rvw pack zips it`,
      });
      return;
    }
    const source = await readReviewSource(path);
    if (!source.ok) {
      writeCannotRun(this, layout, sourceError(path, source));
      return;
    }
    if (draft) {
      writeDraft(this, layout, flags.out, source.files);
      return;
    }
    const out = resolve(this.cwd, flags.out ?? siblingFolder(path));
    if (insideReview(this, layout, out)) {
      return;
    }
    const written = writtenOrError(out, await writeReviewFolder(out, source.files));
    if (!written.ok) {
      writeCannotRun(this, layout, written.error);
      return;
    }
    report(this, layout, { ok: true, out, draft: false, pinned: null, leftOut: null });
  },
});

/** Whether `out` is inside a review folder (`outInsideReview`), refused and said. */
function insideReview(context: LocalContext, layout: JsonLayout | null, out: string): boolean {
  const inside = outInsideReview(out);
  if (inside === null) {
    return false;
  }
  writeCannotRun(context, layout, inside);
  return true;
}

/** `x.reviewer.zip` → `x.reviewer`, beside it. */
function siblingFolder(path: string): string {
  return `${path.slice(0, path.length - reviewSuffix("zip").length)}${reviewSuffix("folder")}`;
}

/** The review as a draft: read as the app reads it (tolerantly, what was left out named), written
 * back as a draft's files — no patch, a draft `review.json` pinned in the checkout the cwd is in. */
function writeDraft(
  context: LocalContext,
  layout: JsonLayout | null,
  out: string | undefined,
  files: ReviewFiles,
): void {
  const read = reviewFromFiles(files, "tolerant");
  if (!read.ok) {
    writeRefused(context, layout, out ?? DRAFT_DIR, read.problems.map(locatedFileProblem));
    return;
  }
  const toplevel = git(context.env, context.cwd, {
    subcommand: "rev-parse",
    args: ["--show-toplevel"],
  });
  if (!toplevel.ok) {
    writeCannotRun(context, layout, {
      code: "gitFailed",
      message: `a draft is pinned in a checkout, and ${context.cwd} is in none: ${toplevel.message}`,
    });
    return;
  }
  const repo = toplevel.stdout.trim();
  const draft = draftOf(context.env, repo, read.artifact);
  if (!draft.ok) {
    writeCannotRun(context, layout, draft.error);
    return;
  }
  const draftFiles = new Map(filesOfArtifact(read.artifact));
  draftFiles.delete(PATCH_DIFF);
  draftFiles.set(REVIEW_JSON, encodeText(draftReviewJsonText(draft.json)));
  const root = out === undefined ? join(repo, DRAFT_DIR) : resolve(context.cwd, out);
  if (insideReview(context, layout, root)) {
    return;
  }
  const written = writeDraftFolder(root, draftFiles);
  if (!written.ok) {
    writeCannotRun(
      context,
      layout,
      "error" in written
        ? written.error
        : {
            code: "outExists",
            message: `${root} already exists — remove it, or name another --out`,
          },
    );
    return;
  }
  if (out === undefined) {
    const excluded = excludeDrafts(context.env, repo);
    if (!excluded.ok) {
      writeCannotRun(context, layout, excluded.error);
      return;
    }
  }
  report(context, layout, {
    ok: true,
    out: root,
    draft: true,
    pinned: draft.json.pinned,
    leftOut: read.leftOut,
  });
}

function draftOf(
  env: NodeJS.ProcessEnv,
  repo: string,
  artifact: ReviewArtifact,
): { ok: true; json: DraftReviewJson } | { ok: false; error: CliError } {
  // The head is pinned where the review was written when it says so, and that commit is resolved
  // here too: written unresolved, a review unpacked in another repository pinned a commit that
  // repository lacks, and the `rvw init --repin` the next check asked for would have moved the
  // review onto that repository's unrelated branch.
  const headRef = artifact.reviewedHead ?? artifact.head;
  const base = resolveCommit(env, repo, artifact.base);
  const head = resolveCommit(env, repo, headRef);
  if (base === null || head === null) {
    const [end, ref] = base === null ? ["base", artifact.base] : ["head", headRef];
    return {
      ok: false,
      error: {
        code: "badRef",
        message: `the review's ${end} ${ref} names no commit in ${repo} — fetch it, or unpack in the checkout it was written in`,
      },
    };
  }
  return {
    ok: true,
    json: {
      format: REVIEW_FORMAT,
      repo,
      base: artifact.base,
      head: artifact.head,
      ...(artifact.pr === undefined ? {} : { pr: artifact.pr }),
      pinned: { base, head },
    },
  };
}

function writeRefused(
  context: LocalContext,
  layout: JsonLayout | null,
  path: string,
  located: readonly LocatedProblem[],
): void {
  context.process.exitCode = EXIT_PROBLEMS;
  if (layout !== null) {
    writeJson(context, { ok: false, located }, layout);
    return;
  }
  context.process.stderr.write(
    `${path}: ${located.length} problem(s) the folder form cannot hold — nothing written\n`,
  );
  for (const problem of located) {
    context.process.stderr.write(`${locatedLine(problem)}\n`);
  }
}

function report(context: LocalContext, layout: JsonLayout | null, out: UnpackReport): void {
  context.process.exitCode = EXIT_READY;
  if (layout !== null) {
    writeJson(context, out, layout);
    return;
  }
  context.process.stdout.write(`${out.out}: ${out.draft ? "draft" : "review folder"} written\n`);
  if (out.pinned !== null) {
    context.process.stdout.write(
      `pinned: base ${out.pinned.base.slice(0, 12)}, head ${out.pinned.head.slice(0, 12)} — rvw check, then rvw emit\n`,
    );
  }
  writeLeftOut(context, out.leftOut);
}
