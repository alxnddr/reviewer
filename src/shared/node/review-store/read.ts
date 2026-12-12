import { realpath, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type * as z from "zod";
import { errnoCode } from "../../errors";
import { parseArtifactBytes, parseArtifactTolerantly, type ReviewArtifact } from "../../review";
import { filesOfLegacyArtifact } from "../../review-files/legacy";
import type { ReviewFiles } from "../../review-files/names";
import type { ReadMode, ReviewFileProblem } from "../../review-files/problems";
import { reviewFromFiles, type FileLocations } from "../../review-files/read";
import { reviewKindOf } from "../../review-kind";
import { mergeLeftOut, type ReviewLeftOut } from "../../review-left-out";
import { readCapped, readFolder } from "./folder";
import { REVIEW_MAX_BYTES, shownName, type ReviewSourceFailure } from "./limits";
import { digestOf } from "./write";
import { readZip } from "./zip";

// A path on disk → a review, through one door for every kind. `readReviewSource` is the shell: it
// tells the kind by name, checks the disk agrees, follows the review's own path if it is a link
// (and keys it by the real path, which is what sessions and progress are deduped by), and reads
// the folder, the zip or the JSON under every cap in `limits.ts`. `loadReview` hands what was read
// to the pure core and answers the artifact, by mode: `strict` for `rvw check` and `emit`,
// `tolerant` for the app.
//
// A `.reviewer.json` is read as it always was (strict: `parseArtifactBytes`; tolerant:
// `parseArtifactTolerantly`) and then, tolerantly, through the folder it converts to
// (`filesOfLegacyArtifact` → `reviewFromFiles`), so every reader after this sees one shape
// whatever the input was. The two reads each say what they left out; the reader is owed both.
//
// Asynchronous, so main's listing of up to two hundred reviews never blocks a window; the CLI's
// `check` and `emit` are async verbs already, and nothing here spawns a child.

/** What `readReviewSource` read: a folder's or a zip's files, root-relative, or a JSON artifact's
 * bytes, which become files only once the mode has chosen how the JSON is read. */
export type ReviewSource =
  | { ok: true; kind: "json"; bytes: Uint8Array; realPath: string; modifiedMs: number }
  | { ok: true; kind: "folder" | "zip"; files: ReviewFiles; realPath: string; modifiedMs: number };

export type ReviewSourceRead = ReviewSource | ReviewSourceFailure;

/** Reads the review at `path`. `modifiedMs` is when it last changed: a file's mtime, or for a
 * folder the newest mtime of anything in it (`readFolder`). */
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
    const folder = await readFolder(realPath, stats.mtimeMs);
    return folder.ok
      ? { ok: true, kind, files: folder.files, realPath, modifiedMs: folder.modifiedMs }
      : folder;
  }
  if (stats.size > REVIEW_MAX_BYTES) {
    return { ok: false, code: "tooLarge", measure: "onDisk" };
  }
  const bytes = await readCapped(realPath, stats.size, "top");
  if (!(bytes instanceof Uint8Array)) {
    const name = shownName(basename(realPath));
    switch (bytes.kind) {
      case "grew":
        return { ok: false, code: "changedWhileReading", name };
      case "special":
      case "link":
        return { ok: false, code: "wrongType" };
      case "error":
        return { ok: false, code: "unreadable", errno: errnoCode(bytes.error) ?? null };
    }
  }
  if (kind === "json") {
    return { ok: true, kind, bytes, realPath, modifiedMs: stats.mtimeMs };
  }
  const zip = readZip(bytes);
  return zip.ok ? { ok: true, kind, files: zip.files, realPath, modifiedMs: stats.mtimeMs } : zip;
}

/** Whether a sealed folder or zip is still what `rvw emit` wrote: its `review.json` digest against
 * the digest of its other files. `absent` for a review sealed without one (converted from JSON,
 * or written by hand). */
export type DigestStatus = "matches" | "differs" | "absent";

type Loaded = {
  ok: true;
  artifact: ReviewArtifact;
  /** What a tolerant read dropped and named; null when nothing, and always for a strict read. */
  leftOut: ReviewLeftOut | null;
  realPath: string;
  modifiedMs: number;
};

/** A loaded review. A folder or a zip carries where each field's text starts in its files
 * (`FileLocations`, for locating the gate's problems) and its digest status; a JSON artifact has
 * neither, because its problems are JSON paths and nothing seals it. */
export type LoadedReview = Loaded &
  ({ kind: "json" } | { kind: "folder" | "zip"; locations: FileLocations; digest: DigestStatus });

export type ReviewLoadFailure =
  | ReviewSourceFailure
  /** The core refused the files. Each problem's `file` is shown text (`shownName`). For a
   * `.reviewer.json` read tolerantly these name files of the folder it converts to. */
  | { ok: false; code: "invalidFiles"; problems: readonly ReviewFileProblem[] }
  /** The JSON parse refused a `.reviewer.json`, with zod's issues as `review.ts` reports them. */
  | { ok: false; code: "invalidArtifact"; issues: readonly z.core.$ZodIssue[] };

export type ReviewLoad = LoadedReview | ReviewLoadFailure;

export async function loadReview(path: string, mode: ReadMode): Promise<ReviewLoad> {
  const source = await readReviewSource(path);
  if (!source.ok) {
    return source;
  }
  const { realPath, modifiedMs } = source;
  if (source.kind === "json") {
    const read = jsonArtifact(source.bytes, mode);
    return read.ok ? { ...read, kind: "json", realPath, modifiedMs } : read;
  }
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

/** Decoded as `readFile(path, "utf8")` decodes, which is how the app has always read one: lossy,
 * and a byte order mark kept for the JSON parse to refuse. */
const jsonDecoder = new TextDecoder("utf-8", { ignoreBOM: true });

type JsonArtifact =
  | { ok: true; artifact: ReviewArtifact; leftOut: ReviewLeftOut | null }
  | ReviewLoadFailure;

function jsonArtifact(bytes: Uint8Array, mode: ReadMode): JsonArtifact {
  const text = jsonDecoder.decode(bytes);
  if (mode === "strict") {
    const parsed = parseArtifactBytes(text);
    return parsed.ok
      ? { ok: true, artifact: parsed.artifact, leftOut: null }
      : { ok: false, code: "invalidArtifact", issues: parsed.issues };
  }
  const parsed = parseArtifactTolerantly(text);
  if (!parsed.ok) {
    return { ok: false, code: "invalidArtifact", issues: parsed.issues };
  }
  const converted = reviewFromFiles(filesOfLegacyArtifact(parsed.artifact), "tolerant");
  if (!converted.ok) {
    return invalidFiles(converted.problems);
  }
  return {
    ok: true,
    artifact: converted.artifact,
    leftOut: mergeLeftOut(parsed.leftOut, converted.leftOut),
  };
}

function invalidFiles(problems: readonly ReviewFileProblem[]): ReviewLoadFailure {
  return {
    ok: false,
    code: "invalidFiles",
    problems: problems.map((problem) => ({ ...problem, file: shownName(problem.file) })),
  };
}
