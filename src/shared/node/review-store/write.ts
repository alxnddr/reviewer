import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { errnoCode } from "../../errors";
import { digestInput } from "../../review-files/digest";
import { REVIEW_JSON, type ReviewFiles } from "../../review-files/names";
import type { ReviewFileProblem } from "../../review-files/problems";
import { isDraft, readReviewJson } from "../../review-files/review-json";
import { decodeText, encodeText } from "../../review-files/text";
import { sealedReviewJsonText } from "../../review-files/write";
import { reviewKindOf } from "../../review-kind";
import {
  badNameReason,
  foldersOf,
  shownName,
  writeRefusal,
  type BadNameReason,
  type CapRefusal,
} from "./limits";
import { zipReview } from "./zip";

// A review's files → its digest, its sealed `review.json`, and a folder or a zip on disk. The core
// (`shared/review-files/`) spells the files and the digest's input; hashing and writing are the
// node shells', and these are the ones both `rvw emit` and the app's Export call.
//
// A write never leaves a partial review at the destination: the files go to a sibling whose name
// starts with a dot (so no lister takes it for a review) and are renamed into place in one step,
// and a failure removes the sibling. An existing destination is refused, never replaced: a review
// is a handoff someone may not have opened yet. The check runs before the write and again right
// before the rename; between that second check and the rename a destination someone else creates
// can still be replaced (an empty folder, or a file under a zip's name), because node offers no
// rename that refuses an existing target.

/** `sha256:` and the hex sha256 of the core's digest input: the same for a folder and its zip,
 * because both hand the core the same files. */
export function digestOf(files: ReviewFiles): string {
  return `sha256:${createHash("sha256").update(digestInput(files)).digest("hex")}`;
}

export type Sealing =
  | { ok: true; files: ReviewFiles; digest: string }
  | { ok: false; problems: readonly ReviewFileProblem[] };

/** `files` with the digest of the rest written into `review.json`, which must be a sealed one (as
 * `filesOfArtifact` writes it). A digest already there is replaced. */
export function sealedFiles(files: ReviewFiles): Sealing {
  const bytes = files.get(REVIEW_JSON);
  if (bytes === undefined) {
    return {
      ok: false,
      problems: [{ file: REVIEW_JSON, line: 1, column: 1, kind: "reviewJsonMissing" }],
    };
  }
  const decoded = decodeText(REVIEW_JSON, bytes, "json");
  if (!decoded.ok) {
    return { ok: false, problems: [decoded.problem] };
  }
  const read = readReviewJson(decoded.text, "strict");
  if (!read.ok) {
    return read;
  }
  if (isDraft(read.reviewJson)) {
    return {
      ok: false,
      problems: [{ file: REVIEW_JSON, line: 1, column: 1, kind: "draftNotSealed" }],
    };
  }
  const digest = digestOf(files);
  // A key given twice keeps its first place and its last value, so `review.json` stays where the
  // map had it.
  const sealed = new Map([
    ...files,
    [REVIEW_JSON, encodeText(sealedReviewJsonText({ ...read.reviewJson, digest }))],
  ]);
  return { ok: true, files: sealed, digest };
}

export type ReviewWrite =
  | { ok: true; path: string }
  /** The destination's name is not the kind being written (`x.reviewer`, `x.reviewer.zip`). */
  | { ok: false; code: "wrongExtension" }
  | { ok: false; code: "exists" }
  | { ok: false; code: "badEntryName"; name: string; reason: BadNameReason }
  /** The reader would refuse what was written: too many entries, too deep, or too large. */
  | CapRefusal
  | { ok: false; code: "writeFailed"; errno: string | null };

/** The errnos a rename gives when its target appeared after the check: a folder not empty, or a
 * file where a folder goes (or the reverse). */
const TARGET_EXISTS = new Set(["EEXIST", "ENOTEMPTY", "ENOTDIR", "EISDIR"]);

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    return errnoCode(error) !== "ENOENT";
  }
}

/** A dot-named sibling of `target`, unique, for writing into before the rename. */
function siblingOf(target: string): string {
  return join(dirname(target), `.${basename(target)}-${randomUUID()}`);
}

/** Writes `files` as the folder `dest` (`x.reviewer`). */
export async function writeReviewFolder(dest: string, files: ReviewFiles): Promise<ReviewWrite> {
  if (reviewKindOf(dest) !== "folder") {
    return { ok: false, code: "wrongExtension" };
  }
  for (const path of files.keys()) {
    const reason = badNameReason(path);
    if (reason !== null) {
      return { ok: false, code: "badEntryName", name: shownName(path), reason };
    }
  }
  const refusal = writeRefusal(files, 0);
  if (refusal !== null) {
    return refusal;
  }
  const target = resolve(dest);
  const temp = siblingOf(target);
  return await placed(target, temp, async () => {
    await mkdir(temp);
    // Sorted, so a folder is made before the folders inside it.
    for (const folder of [...foldersOf(files.keys())].toSorted()) {
      await mkdir(join(temp, folder));
    }
    for (const [path, bytes] of files) {
      await writeFile(join(temp, path), bytes, { flag: "wx" });
    }
  });
}

const ZIP_EXTENSION = ".zip";

/** Writes `files` as the zip `dest` (`x.reviewer.zip`), whose one top-level folder is `dest`'s
 * name without `.zip` (`zipReview`). */
export async function writeReviewZip(dest: string, files: ReviewFiles): Promise<ReviewWrite> {
  if (reviewKindOf(dest) !== "zip") {
    return { ok: false, code: "wrongExtension" };
  }
  const target = resolve(dest);
  const zipped = zipReview(files, basename(target).slice(0, -ZIP_EXTENSION.length));
  if (!zipped.ok) {
    return zipped;
  }
  const temp = siblingOf(target);
  return await placed(target, temp, () => writeFile(temp, zipped.bytes, { flag: "wx" }));
}

/** Runs `write` into `temp`, then renames `temp` to `target`, refusing an existing target and
 * removing `temp` on any failure. */
async function placed(
  target: string,
  temp: string,
  write: () => Promise<void>,
): Promise<ReviewWrite> {
  if (await exists(target)) {
    return { ok: false, code: "exists" };
  }
  try {
    await write();
  } catch (error) {
    await removed(temp);
    return { ok: false, code: "writeFailed", errno: errnoCode(error) ?? null };
  }
  if (await exists(target)) {
    await removed(temp);
    return { ok: false, code: "exists" };
  }
  try {
    await rename(temp, target);
  } catch (error) {
    await removed(temp);
    const errno = errnoCode(error) ?? null;
    return errno !== null && TARGET_EXISTS.has(errno)
      ? { ok: false, code: "exists" }
      : { ok: false, code: "writeFailed", errno };
  }
  return { ok: true, path: target };
}

/** Removes a sibling a write left, answering even when it cannot: the write's own failure is what
 * the caller is owed, and a dot-named leftover is listed by nothing. */
async function removed(temp: string): Promise<void> {
  try {
    await rm(temp, { recursive: true, force: true });
  } catch {
    // Left behind: the dot in its name keeps every lister from taking it for a review.
  }
}
