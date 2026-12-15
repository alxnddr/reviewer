import { existsSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { errorMessage } from "../src/shared/errors";
import type { ReviewArtifact, ReviewComment, ReviewOverview } from "../src/shared/review";
import { REVIEW_JSON, REVIEW_MD, type ReviewFiles } from "../src/shared/review-files/names";
import type { ReadMode, ReviewFileProblem } from "../src/shared/review-files/problems";
import { readReviewFiles, reviewFromFiles } from "../src/shared/review-files/read";
import type { FolderLayer } from "../src/shared/review-files/read-layers";
import type { FileLocations } from "../src/shared/review-files/reading";
import { isDraft, type DraftReviewJson } from "../src/shared/review-files/review-json";
import type { ReviewLeftOut } from "../src/shared/review-left-out";
import { reviewKindOf } from "../src/shared/review-kind";
import { readFolder } from "../src/shared/node/review-store/folder";
import { readReviewSource, type DigestStatus } from "../src/shared/node/review-store/read";
import { digestOf } from "../src/shared/node/review-store/write";
import type { CliError } from "./errors";
import { toplevel } from "./git";
import { locatedFileProblem, type LocatedProblem } from "./located";
import { existingOverview, NO_OVERVIEW_PROBLEM, overviewKeyProblems } from "./overview-text";
import { sourceError } from "./source-error";

export const DRAFT_DIR = join(".rvw", "review");

export type DraftFolder = {
  readonly form: "draft";
  readonly root: string;
  readonly reviewJson: DraftReviewJson;
  readonly overview: ReviewOverview | null;
  readonly overviewPending: boolean;
  readonly layers: FolderLayer[];
  readonly comments: ReviewComment[];
  readonly locations: FileLocations;
  readonly files: ReviewFiles;
};

export type SealedReview = {
  readonly form: "sealed";
  readonly artifact: ReviewArtifact;
  readonly leftOut: ReviewLeftOut | null;
  readonly locations: FileLocations;
  readonly digest: DigestStatus;
};

export type CliReview = DraftFolder | SealedReview;

type CliReviewRead =
  | { readonly kind: "read"; readonly review: CliReview }
  | {
      readonly kind: "refused";
      readonly problems: readonly ReviewFileProblem[];
      readonly overviewPending: boolean;
      readonly overviewProblems: readonly LocatedProblem[];
    }
  | { readonly kind: "cannotRun"; readonly error: CliError };

export async function readCliReview(
  cwd: string,
  path: string,
  mode: ReadMode = "strict",
): Promise<CliReviewRead> {
  const absolute = resolve(cwd, path);
  const kind = reviewKindOf(absolute);
  if (kind === null) {
    return await unnamedFolder(absolute, mode);
  }
  const source = await readReviewSource(absolute);
  if (!source.ok) {
    return { kind: "cannotRun", error: sourceError(absolute, source) };
  }
  return fromFiles(source.realPath, source.files, mode);
}

async function unnamedFolder(absolute: string, mode: ReadMode): Promise<CliReviewRead> {
  let root;
  try {
    root = await realpath(absolute);
    const stats = await stat(root);
    if (!stats.isDirectory()) {
      return {
        kind: "cannotRun",
        error: {
          code: "badArtifactPath",
          message: `${absolute} is not a review: name a .reviewer folder, a .reviewer.zip, or a draft folder`,
        },
      };
    }
  } catch (error) {
    return {
      kind: "cannotRun",
      error: {
        code: "artifactUnreadable",
        message: `cannot read ${absolute}: ${errorMessage(error)}`,
      },
    };
  }
  const folder = await readFolder(root);
  if (!folder.ok) {
    return { kind: "cannotRun", error: sourceError(root, folder) };
  }
  return fromFiles(root, folder.files, mode);
}

function fromFiles(path: string, files: ReviewFiles, mode: ReadMode): CliReviewRead {
  const pending = existingOverview(files).kind === "placeholder";
  const withoutPlaceholder = new Map([...files].filter(([name]) => !pending || name !== REVIEW_MD));
  const draftRead = readReviewFiles(withoutPlaceholder, mode);
  const read =
    pending && draftRead.ok && !isDraft(draftRead.reviewJson)
      ? readReviewFiles(files, mode)
      : draftRead;
  if (!read.ok) {
    return {
      kind: "refused",
      problems: read.problems,
      overviewPending: pending,
      overviewProblems: overviewKeyProblems(files),
    };
  }
  if (isDraft(read.reviewJson)) {
    return {
      kind: "read",
      review: {
        form: "draft",
        root: path,
        reviewJson: read.reviewJson,
        overview: read.overview,
        overviewPending: pending,
        layers: read.layers,
        comments: read.comments,
        locations: read.locations,
        files,
      },
    };
  }
  const sealed = reviewFromFiles(files, mode);
  if (!sealed.ok) {
    return {
      kind: "refused",
      problems: sealed.problems,
      overviewPending: false,
      overviewProblems: overviewKeyProblems(files),
    };
  }
  const { digest } = sealed.reviewJson;
  return {
    kind: "read",
    review: {
      form: "sealed",
      artifact: sealed.artifact,
      leftOut: sealed.leftOut,
      locations: sealed.locations,
      digest: digestStatus(files, digest),
    },
  };
}

export function refusedProblems(
  read: Extract<CliReviewRead, { kind: "refused" }>,
): LocatedProblem[] {
  return [
    ...(read.overviewPending ? [NO_OVERVIEW_PROBLEM] : []),
    ...read.problems.map(locatedFileProblem),
    ...read.overviewProblems,
  ];
}

export function defaultReviewPath(
  env: NodeJS.ProcessEnv,
  cwd: string,
  repo: string | undefined,
): { ok: true; path: string } | { ok: false; error: CliError } {
  // Not "any folder holding review.json": a repository root that tracks one is not a review.
  if (repo === undefined && (reviewKindOf(cwd) === "folder" || isDraftFolder(cwd))) {
    return { ok: true, path: cwd };
  }
  const top = toplevel(env, resolve(cwd, repo ?? "."));
  if (!top.ok) {
    return {
      ok: false,
      error: {
        code: "noDraft",
        message: `no draft: ${cwd} is not in a git checkout, so there is no .rvw/review/ to read — run rvw init in the checkout, or name a review`,
      },
    };
  }
  const path = join(top.path, DRAFT_DIR);
  if (!existsSync(join(path, REVIEW_JSON))) {
    return {
      ok: false,
      error: {
        code: "noDraft",
        message: `no draft at ${path} — run rvw init to start one, or name a review`,
      },
    };
  }
  return { ok: true, path };
}

export function isDraftFolder(dir: string): boolean {
  return dir.endsWith(`${sep}${DRAFT_DIR}`) && existsSync(join(dir, REVIEW_JSON));
}

function digestStatus(files: ReviewFiles, digest: string | undefined): DigestStatus {
  if (digest === undefined) {
    return "absent";
  }
  return digestOf(files) === digest ? "matches" : "differs";
}
