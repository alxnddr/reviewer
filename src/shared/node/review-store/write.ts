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

export function digestOf(files: ReviewFiles): string {
  return `sha256:${createHash("sha256").update(digestInput(files)).digest("hex")}`;
}

export type Sealing =
  | { ok: true; files: ReviewFiles; digest: string }
  | { ok: false; problems: readonly ReviewFileProblem[] };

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
  const sealed = new Map([
    ...files,
    [REVIEW_JSON, encodeText(sealedReviewJsonText({ ...read.reviewJson, digest }))],
  ]);
  return { ok: true, files: sealed, digest };
}

export type ReviewWrite =
  | { ok: true; path: string }
  | { ok: false; code: "wrongExtension" }
  | { ok: false; code: "exists" }
  | { ok: false; code: "badEntryName"; name: string; reason: BadNameReason }
  | CapRefusal
  | { ok: false; code: "writeFailed"; errno: string | null };

const TARGET_EXISTS = new Set(["EEXIST", "ENOTEMPTY", "ENOTDIR", "EISDIR"]);

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    return errnoCode(error) !== "ENOENT";
  }
}

function siblingOf(target: string): string {
  return join(dirname(target), `.${basename(target)}-${randomUUID()}`);
}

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
    for (const folder of [...foldersOf(files.keys())].toSorted()) {
      await mkdir(join(temp, folder));
    }
    for (const [path, bytes] of files) {
      await writeFile(join(temp, path), bytes, { flag: "wx" });
    }
  });
}

const ZIP_EXTENSION = ".zip";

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

// node has no rename that refuses an existing target, so a destination created after the second check is replaced.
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

async function removed(temp: string): Promise<void> {
  try {
    await rm(temp, { recursive: true, force: true });
  } catch {}
}
