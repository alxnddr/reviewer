import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { errnoCode } from "../../errors";
import type { ReviewArtifact } from "../../review";
import type { ReviewFiles } from "../../review-files/names";
import type { ReadMode, ReviewFileProblem } from "../../review-files/problems";
import { reviewFromFiles } from "../../review-files/read";
import type { FileLocations } from "../../review-files/reading";
import { reviewKindOf, type ReviewKind } from "../../review-kind";
import type { ReviewLeftOut } from "../../review-left-out";
import { readCapped, readFolder, topFailure } from "./folder";
import { REVIEW_MAX_BYTES, shownName, type ReviewSourceFailure } from "./limits";
import { digestOf } from "./write";
import { readZip } from "./zip-read";

type ReviewSource = {
  ok: true;
  kind: ReviewKind;
  files: ReviewFiles;
  realPath: string;
  modifiedMs: number;
};

type ReviewSourceRead = ReviewSource | ReviewSourceFailure;

export async function readReviewSource(path: string): Promise<ReviewSourceRead> {
  const kind = reviewKindOf(path);
  if (kind === null) {
    return { ok: false, code: "wrongExtension" };
  }
  const absolute = resolve(path);
  let stats;
  let realPath;
  try {
    stats = await stat(absolute);
    realPath = await realpath(absolute);
  } catch (error) {
    const errno = errnoCode(error) ?? null;
    return errno === "ENOENT"
      ? { ok: false, code: "notFound" }
      : { ok: false, code: "unreadable", errno };
  }
  if (kind === "folder" ? !stats.isDirectory() : !stats.isFile()) {
    return { ok: false, code: "wrongType" };
  }
  if (kind === "folder") {
    const folder = await readFolder(realPath);
    return folder.ok
      ? { ok: true, kind, files: folder.files, realPath, modifiedMs: folder.modifiedMs }
      : folder;
  }
  if (stats.size > REVIEW_MAX_BYTES) {
    return { ok: false, code: "tooLarge", measure: "onDisk" };
  }
  const bytes = await readCapped(realPath, stats.size, { kind: "top" });
  if (!(bytes instanceof Uint8Array)) {
    return topFailure(bytes, realPath);
  }
  const zip = readZip(bytes);
  return zip.ok ? { ok: true, kind, files: zip.files, realPath, modifiedMs: stats.mtimeMs } : zip;
}

export type DigestStatus = "matches" | "differs" | "absent";

type LoadedReview = {
  ok: true;
  kind: ReviewKind;
  artifact: ReviewArtifact;
  leftOut: ReviewLeftOut | null;
  locations: FileLocations;
  digest: DigestStatus;
  realPath: string;
  modifiedMs: number;
};

export type ReviewLoadFailure =
  | ReviewSourceFailure
  | { ok: false; code: "invalidFiles"; problems: readonly ReviewFileProblem[] };

export type ReviewLoad = LoadedReview | ReviewLoadFailure;

export async function loadReview(path: string, mode: ReadMode): Promise<ReviewLoad> {
  const source = await readReviewSource(path);
  if (!source.ok) {
    return source;
  }
  const { realPath, modifiedMs } = source;
  const read = reviewFromFiles(source.files, mode);
  if (!read.ok) {
    return invalidFiles(read.problems);
  }
  const sealed = read.reviewJson.digest;
  return {
    ok: true,
    kind: source.kind,
    artifact: read.artifact,
    leftOut: read.leftOut,
    locations: read.locations,
    digest: digestStatus(source.files, sealed),
    realPath,
    modifiedMs,
  };
}

function digestStatus(files: ReviewFiles, sealed: string | undefined): DigestStatus {
  if (sealed === undefined) {
    return "absent";
  }
  return digestOf(files) === sealed ? "matches" : "differs";
}

function invalidFiles(problems: readonly ReviewFileProblem[]): ReviewLoadFailure {
  return {
    ok: false,
    code: "invalidFiles",
    problems: problems.map((problem) => ({ ...problem, file: shownName(problem.file) })),
  };
}
