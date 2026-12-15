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
import { EXIT_READY, type LocalContext } from "../context";
import { pinnedLine, resolveCommit } from "../draft-pins";
import { draftReviewJsonText, excludeDrafts, writeDraftFolder } from "../draft-write";
import {
  jsonLayout,
  PRETTY_FLAG,
  writeCannotRun,
  writeJson,
  type CliError,
  type JsonFlags,
  type JsonLayout,
} from "../errors";
import { toplevel } from "../git";
import { locatedFileProblem, writeRefusal } from "../located";
import { outInsideReview } from "../out-path";
import { DRAFT_DIR } from "../review-source";
import { writtenOrError } from "../review-write";
import { sourceError } from "../source-error";
import { writeLeftOut } from "../warnings";

type UnpackFlags = JsonFlags & { readonly out?: string; readonly draft?: boolean };

type UnpackReport = {
  readonly ok: true;
  readonly out: string;
  readonly draft: boolean;
  readonly pinned: DraftReviewJson["pinned"] | null;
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

function insideReview(context: LocalContext, layout: JsonLayout | null, out: string): boolean {
  const inside = outInsideReview(out);
  if (inside === null) {
    return false;
  }
  writeCannotRun(context, layout, inside);
  return true;
}

function siblingFolder(path: string): string {
  return `${path.slice(0, path.length - reviewSuffix("zip").length)}${reviewSuffix("folder")}`;
}

function writeDraft(
  context: LocalContext,
  layout: JsonLayout | null,
  out: string | undefined,
  files: ReviewFiles,
): void {
  const read = reviewFromFiles(files, "tolerant");
  if (!read.ok) {
    const located = read.problems.map(locatedFileProblem);
    const header = `${out ?? DRAFT_DIR}: ${located.length} problem(s) the folder form cannot hold — nothing written`;
    writeRefusal(context, layout, header, located);
    return;
  }
  const top = toplevel(context.env, context.cwd);
  if (!top.ok) {
    writeCannotRun(context, layout, {
      code: "gitFailed",
      message: `a draft is pinned in a checkout, and ${context.cwd} is in none: ${top.message}`,
    });
    return;
  }
  const repo = top.path;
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

function report(context: LocalContext, layout: JsonLayout | null, out: UnpackReport): void {
  context.process.exitCode = EXIT_READY;
  if (layout !== null) {
    writeJson(context, out, layout);
    return;
  }
  context.process.stdout.write(`${out.out}: ${out.draft ? "draft" : "review folder"} written\n`);
  if (out.pinned !== null) {
    context.process.stdout.write(`${pinnedLine(out.pinned)} — rvw check, then rvw emit\n`);
  }
  writeLeftOut(context, out.leftOut);
}
