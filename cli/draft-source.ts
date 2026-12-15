import { statSync } from "node:fs";
import { resolve } from "node:path";
import type { PullRequest } from "../src/shared/pull-request";
import type { ReviewComment, ReviewOverview } from "../src/shared/review";
import type { ReviewFiles } from "../src/shared/review-files/names";
import type { FolderLayer } from "../src/shared/review-files/read-layers";
import { reviewKindOf } from "../src/shared/review-kind";
import type { LocalContext } from "./context";
import { writtenNotDraft } from "./draft";
import { checkPins } from "./draft-pins";
import type { CliError } from "./errors";
import { folderMapOf, type FolderMap, type LocatedProblem } from "./located";
import { NO_OVERVIEW_PROBLEM } from "./overview-text";
import { defaultReviewPath, readCliReview, refusedProblems } from "./review-source";

export type Prepared = {
  readonly draft: string;
  readonly overview: ReviewOverview | undefined;
  readonly comments: readonly ReviewComment[];
  readonly layers: readonly FolderLayer[];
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

type DraftNames = { readonly repo?: string; readonly draft?: string };

export async function prepareDraft(
  context: LocalContext,
  flags: DraftNames,
  draftPath: string | undefined,
): Promise<Preparation> {
  if (draftPath !== undefined && flags.draft !== undefined) {
    return cannotRun({
      code: "flagConflict",
      message: "a draft path and --draft name two drafts — drop one",
    });
  }
  const named = draftPath ?? flags.draft;
  if (named === undefined) {
    const found = defaultReviewPath(context.env, context.cwd, flags.repo);
    return found.ok ? await prepareFolder(context, found.path) : cannotRun(found.error);
  }
  if (isDirectory(resolve(context.cwd, named))) {
    return await prepareFolder(context, named);
  }
  if (reviewKindOf(named) === "zip") {
    return cannotRun(writtenNotDraft(named));
  }
  return cannotRun({
    code: "badArtifactPath",
    message: `${named} is not a draft folder — rvw init starts one at .rvw/review/ in the checkout`,
  });
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function cannotRun(error: CliError): Preparation {
  return { kind: "cannotRun", error };
}

async function prepareFolder(context: LocalContext, path: string): Promise<Preparation> {
  const read = await readCliReview(context.cwd, path);
  if (read.kind === "cannotRun") {
    return read;
  }
  const label = `draft ${path}`;
  if (read.kind === "refused") {
    return { kind: "refused", label, located: refusedProblems(read) };
  }
  const review = read.review;
  if (review.form !== "draft") {
    return cannotRun(writtenNotDraft(path));
  }
  if (review.overviewPending) {
    return { kind: "refused", label, located: [NO_OVERVIEW_PROBLEM] };
  }
  const pins = checkPins(context.env, review.reviewJson);
  if (!pins.ok) {
    return cannotRun(pins.error);
  }
  const { reviewJson } = review;
  return {
    kind: "ready",
    prepared: {
      draft: review.root,
      overview: review.overview ?? undefined,
      comments: review.comments,
      layers: review.layers,
      repoPath: reviewJson.repo,
      base: reviewJson.base,
      head: reviewJson.head,
      baseSha: pins.base,
      headSha: pins.head,
      pr: reviewJson.pr ?? null,
      map: folderMapOf(review.locations, review),
      draftFiles: review.files,
    },
  };
}
