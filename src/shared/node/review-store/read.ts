import { realpath, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { errnoCode } from "../../errors";
import type { ReviewArtifact } from "../../review";
import type { ReviewFiles } from "../../review-files/names";
import type { ReadMode, ReviewFileProblem } from "../../review-files/problems";
import { reviewFromFiles, type FileLocations } from "../../review-files/read";
import { reviewKindOf, type ReviewKind } from "../../review-kind";
import type { ReviewLeftOut } from "../../review-left-out";
import { readCapped, readFolder } from "./folder";
import { REVIEW_MAX_BYTES, shownName, type ReviewSourceFailure } from "./limits";
import { digestOf } from "./write";
import { readZip } from "./zip";

export type ReviewSource = {
  ok: true;
  kind: ReviewKind;
  files: ReviewFiles;
  realPath: string;
  modifiedMs: number;
};

export type ReviewSourceRead = ReviewSource | ReviewSourceFailure;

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
    const name = shownName(basename(realPath));
    switch (bytes.kind) {
      case "grew":
      case "swapped":
        return { ok: false, code: "changedWhileReading", name };
      case "special":
      case "link":
        return { ok: false, code: "wrongType" };
      case "error":
        return { ok: false, code: "unreadable", errno: errnoCode(bytes.error) ?? null };
    }
  }
  const zip = readZip(bytes);
  return zip.ok ? { ok: true, kind, files: zip.files, realPath, modifiedMs: stats.mtimeMs } : zip;
}

export type DigestStatus = "matches" | "differs" | "absent";

export type LoadedReview = {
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
    digest:
      sealed === undefined ? "absent" : digestOf(source.files) === sealed ? "matches" : "differs",
    realPath,
    modifiedMs,
  };
}

function invalidFiles(problems: readonly ReviewFileProblem[]): ReviewLoadFailure {
  return {
    ok: false,
    code: "invalidFiles",
    problems: problems.map((problem) => ({ ...problem, file: shownName(problem.file) })),
  };
}
