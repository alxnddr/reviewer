import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { loadReview, type ReviewLoadFailure } from "../../shared/node/review-store/read";
import { REVIEW_BEHIND_SWITCH, REVIEW_REPO_SWITCH } from "../../shared/node/reviews-dir";
import { importArtifact, type ImportedReview, type ReviewStamp } from "../../shared/review";
import { describeReviewFileProblem } from "../../shared/review-files/problems";
import type { ReviewOpenFailure } from "../../shared/review-ipc";
import { reviewKindOf } from "../../shared/review-kind";

export type ReviewImportResult =
  | { ok: true; review: ImportedReview; path: string }
  | { ok: false; failure: ReviewOpenFailure };

export async function importReviewFromPath(
  rawPath: string,
  stamp: ReviewStamp,
): Promise<ReviewImportResult> {
  const loaded = await loadReview(rawPath, "tolerant");
  if (!loaded.ok) {
    return { ok: false, failure: openFailureOf(loaded, rawPath) };
  }
  const review = importArtifact(
    loaded.artifact,
    { leftOut: loaded.leftOut, digest: loaded.digest },
    stamp,
  );
  return { ok: true, review, path: loaded.realPath };
}

function openFailureOf(failure: ReviewLoadFailure, rawPath: string): ReviewOpenFailure {
  switch (failure.code) {
    case "wrongExtension":
      return { code: "wrongExtension" };
    case "notFound":
      return { code: "fileNotFound" };
    case "unreadable":
      return { code: "unreadable" };
    case "wrongType":
      return {
        code: "wrongType",
        expected: reviewKindOf(rawPath) === "folder" ? "folder" : "file",
      };
    case "tooLarge":
      return { code: "tooLarge" };
    case "tooManyEntries":
      return { code: "tooManyEntries" };
    case "tooDeep":
      return { code: "refusedEntry", name: failure.name, reason: "tooDeep" };
    case "symlinkInside":
      return { code: "refusedEntry", name: failure.name, reason: "link" };
    case "specialFile":
      return { code: "refusedEntry", name: failure.name, reason: "special" };
    case "changedWhileReading":
      return { code: "refusedEntry", name: failure.name, reason: "changed" };
    case "badEntryName":
      return { code: "refusedEntry", name: failure.name, reason: "badName" };
    case "duplicateEntry":
      return { code: "refusedEntry", name: failure.name, reason: "duplicate" };
    case "encryptedEntry":
      return { code: "refusedEntry", name: failure.name, reason: "encrypted" };
    case "unsupportedMethod":
      return { code: "refusedEntry", name: failure.name, reason: "unsupportedMethod" };
    case "corruptEntry":
      return { code: "refusedEntry", name: failure.name, reason: "corrupt" };
    case "notAZip":
      return { code: "notAZip", reason: "unreadable" };
    case "manyTopFolders":
      return { code: "notAZip", reason: "manyFolders" };
    case "invalidFiles":
      return { code: "invalidContent", reason: firstProblemReason(failure) };
  }
}

function firstProblemReason(failure: Extract<ReviewLoadFailure, { code: "invalidFiles" }>): string {
  const problem = failure.problems[0];
  if (problem === undefined) {
    return "The folder is not a valid review.";
  }
  return `${problem.file}:${problem.line}:${problem.column} ${describeReviewFileProblem(problem)}`;
}

export function reviewIdentity(path: string): Promise<string> {
  const absolute = resolve(path);
  return realpath(absolute).catch(() => absolute);
}

export type ReviewOpenRequest = { path: string; repo: string | null; behind?: boolean };

export function reviewOpenFromArgv(
  argv: readonly string[],
  workingDirectory: string,
): ReviewOpenRequest | null {
  let artifact: string | undefined;
  for (let index = argv.length - 1; index >= 0 && artifact === undefined; index--) {
    const arg = argv[index];
    if (arg !== undefined && namesReview(arg)) {
      artifact = arg;
    }
  }
  if (artifact === undefined) {
    return null;
  }

  const joined = `${REVIEW_REPO_SWITCH}=`;
  let repo: string | null = null;
  for (const [index, arg] of argv.entries()) {
    if (arg.startsWith(joined) && arg.length > joined.length) {
      repo = resolve(workingDirectory, arg.slice(joined.length));
    } else if (arg === REVIEW_REPO_SWITCH) {
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith("-") && !namesReview(next)) {
        repo = resolve(workingDirectory, next);
      }
    }
  }
  const behind = argv.includes(REVIEW_BEHIND_SWITCH);
  return { path: resolve(workingDirectory, artifact), repo, ...(behind ? { behind } : {}) };
}

function namesReview(arg: string): boolean {
  return !arg.startsWith("-") && reviewKindOf(arg) !== null;
}
