import { join, resolve } from "node:path";
import { buildCommand } from "@stricli/core";
import * as z from "zod";
import type { ReviewArtifact } from "../../src/shared/review";
import type { ReviewLeftOut } from "../../src/shared/review-left-out";
import { filesOfLegacyArtifact } from "../../src/shared/review-files/legacy";
import { PATCH_DIFF, REVIEW_JSON, type ReviewFiles } from "../../src/shared/review-files/names";
import { reviewFromFiles } from "../../src/shared/review-files/read";
import { REVIEW_FORMAT, type DraftReviewJson } from "../../src/shared/review-files/review-json";
import { encodeText } from "../../src/shared/review-files/text";
import { filesOfArtifact } from "../../src/shared/review-files/write";
import { reviewKindOf, reviewSuffix } from "../../src/shared/review-kind";
import { loadReview, readReviewSource } from "../../src/shared/node/review-store/read";
import { sealedFiles, writeReviewFolder } from "../../src/shared/node/review-store/write";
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
import { DRAFT_DIR, enclosingReview, sourceError } from "../review-source";
import { writeLeftOut } from "../warnings";
import { writtenOrError } from "./emit";

// `rvw unpack` — a review in another form, as a folder. Three errands, one verb, because each is
// "give me this review as files I can read or edit":
//
//   - a legacy `.reviewer.json` → a sealed `.reviewer` folder beside it, through the converter the
//     app's Export uses (`filesOfLegacyArtifact`), read the way the app reads it (tolerantly: what
//     this build does not know is dropped and named), then read back strictly, so a text the
//     folder form cannot hold (a carriage return) is a located problem rather than a folder that
//     does not open. Sealed with its digest, so `rvw pack` takes it;
//   - a `.reviewer.zip` → the folder it holds, byte for byte, digest and all;
//   - any of the three with `--draft` → an editable draft at `.rvw/review/` in the checkout, pinned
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

/** The review's files, and what reading it left out. */
type Unpacked =
  | { readonly kind: "files"; readonly files: ReviewFiles; readonly leftOut: ReviewLeftOut | null }
  | { readonly kind: "cannotRun"; readonly error: CliError }
  | { readonly kind: "refused"; readonly located: readonly LocatedProblem[] };

export const unpackCommand = buildCommand<UnpackFlags, [string], LocalContext>({
  docs: {
    brief:
      "A .reviewer.json or .reviewer.zip as a .reviewer folder; --draft to edit any review again",
    fullDescription: [
      "Writes x.reviewer beside x.reviewer.json (converted, sealed with its digest) or beside",
      "x.reviewer.zip (its files as they are), or where --out names; a .reviewer.json is read as",
      "Reviewer reads it, and a key this rvw does not know is left out and named.",
      "--draft writes an editable draft at .rvw/review/ in the checkout instead (or at --out), from",
      "any of the three forms, pinned where the review was written: its reviewedHead, else the",
      "commit its head names now. Then rvw check, and rvw emit when it passes; a draft whose head has",
      "moved since is refused by both until rvw init --repin.",
      "An existing destination is refused (exit 2). Exit 1 when the review holds a text the folder",
      "form cannot (a carriage return, a byte order mark), each located in the file it would be.",
    ].join("\n"),
    customUsage: [
      "change.reviewer.json",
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
          brief: "The review: a .reviewer.json, a .reviewer.zip, or with --draft a .reviewer",
          parse: String,
          placeholder: "review",
        },
      ],
    },
  },
  async func(this: LocalContext, flags: UnpackFlags, source: string): Promise<void> {
    const layout = jsonLayout(flags);
    const path = resolve(this.cwd, source);
    const kind = reviewKindOf(path);
    const draft = flags.draft === true;
    if (kind === null || (kind === "folder" && !draft)) {
      writeCannotRun(this, layout, {
        code: "badArtifactPath",
        message:
          kind === null
            ? `${path} is not a review: name a .reviewer.json, a .reviewer.zip, or with --draft a .reviewer`
            : `${path} is a folder already — --draft makes an editable draft of it, rvw pack zips it`,
      });
      return;
    }
    const unpacked = kind === "json" ? await fromJson(path) : await fromSource(path);
    if (unpacked.kind === "cannotRun") {
      writeCannotRun(this, layout, unpacked.error);
      return;
    }
    if (unpacked.kind === "refused") {
      writeRefused(this, layout, path, unpacked.located);
      return;
    }
    if (draft) {
      writeDraft(this, layout, flags.out, unpacked.files, unpacked.leftOut);
      return;
    }
    const out = resolve(this.cwd, flags.out ?? siblingFolder(path));
    if (insideReview(this, layout, out)) {
      return;
    }
    const written = writtenOrError(out, await writeReviewFolder(out, unpacked.files));
    if (!written.ok) {
      writeCannotRun(this, layout, written.error);
      return;
    }
    report(this, layout, { ok: true, out, draft: false, pinned: null, leftOut: unpacked.leftOut });
  },
});

/** Whether `out` is inside a review folder (`enclosingReview`), refused and said. */
function insideReview(context: LocalContext, layout: JsonLayout | null, out: string): boolean {
  const enclosing = enclosingReview(out);
  if (enclosing === null) {
    return false;
  }
  writeCannotRun(context, layout, {
    code: "flagConflict",
    message: `--out ${out} is inside the review folder ${enclosing}, which holds only a review's own files — write it elsewhere`,
  });
  return true;
}

/** `x.reviewer.json` or `x.reviewer.zip` → `x.reviewer`, beside it. */
function siblingFolder(path: string): string {
  const kind = reviewKindOf(path);
  const suffix = kind === null ? "" : reviewSuffix(kind);
  return `${path.slice(0, path.length - suffix.length)}${reviewSuffix("folder")}`;
}

/** A `.reviewer.json` read as the app reads it, converted, read back strictly, and sealed. */
async function fromJson(path: string): Promise<Unpacked> {
  const loaded = await loadReview(path, "tolerant");
  if (!loaded.ok) {
    switch (loaded.code) {
      case "invalidArtifact":
        return {
          kind: "refused",
          located: loaded.issues.map((issue) => ({
            file: path,
            line: 1,
            column: 1,
            kind: "artifactInvalid",
            message: `${z.core.toDotPath(issue.path) || "(root)"}: ${issue.message}`,
          })),
        };
      case "invalidFiles":
        return { kind: "refused", located: loaded.problems.map(locatedFileProblem) };
      default:
        return { kind: "cannotRun", error: sourceError(path, loaded) };
    }
  }
  const files = filesOfLegacyArtifact(loaded.artifact);
  const readBack = reviewFromFiles(files, "strict");
  if (!readBack.ok) {
    return { kind: "refused", located: readBack.problems.map(locatedFileProblem) };
  }
  const sealed = sealedFiles(files);
  return sealed.ok
    ? { kind: "files", files: sealed.files, leftOut: loaded.leftOut }
    : { kind: "refused", located: sealed.problems.map(locatedFileProblem) };
}

/** A folder's or a zip's files as they are. */
async function fromSource(path: string): Promise<Unpacked> {
  const source = await readReviewSource(path);
  if (!source.ok) {
    return { kind: "cannotRun", error: sourceError(path, source) };
  }
  return source.kind === "json"
    ? await fromJson(path)
    : { kind: "files", files: source.files, leftOut: null };
}

/** The review as a draft: read as the app reads it, written back as a draft's files — no patch,
 * a draft `review.json` pinned in the checkout the cwd is in.
 *
 * What was left out is named from whichever read dropped it. A `.reviewer.json` was read
 * tolerantly before it became files (`leftOut`), and the converter's files hold nothing this
 * build does not know; a folder's or a zip's files are read tolerantly only here (`read.leftOut`),
 * and reporting the parameter alone wrote the draft without an edited-in key or file and said
 * nothing. */
function writeDraft(
  context: LocalContext,
  layout: JsonLayout | null,
  out: string | undefined,
  files: ReviewFiles,
  leftOut: ReviewLeftOut | null,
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
    leftOut: leftOut ?? read.leftOut,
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
