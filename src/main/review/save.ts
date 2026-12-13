import { BrowserWindow, dialog, type FileFilter } from "electron";
import { randomUUID } from "node:crypto";
import { lstat, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { IpcChannel } from "../../shared/ipc";
import type { ReviewFiles } from "../../shared/review-files/names";
import { filesOfLegacyArtifact } from "../../shared/review-files/legacy";
import {
  describeReviewFileProblem,
  type ReviewFileProblem,
} from "../../shared/review-files/problems";
import { reviewFromFiles } from "../../shared/review-files/read";
import type {
  ReviewExportRequest,
  ReviewSaveRequest,
  ReviewSaveResponse,
} from "../../shared/review-ipc";
import { reviewKindOf, reviewSuffix } from "../../shared/review-kind";
import { sealedFiles } from "../../shared/node/review-store/write";
import { zipReview } from "../../shared/node/review-store/zip";
import { registerIpcHandler } from "../ipc-registry";

// The one native-save seam for review export: main owns the save sheet and the disk write so
// neither reaches the sandboxed renderer, and any fs error is mapped to a typed failure — a raw
// error never crosses IPC.
//
// Export writes a `.reviewer.zip`: the form a review is sent in, which opens by drag, argv or
// `rvw open`, and which Archive Utility turns into the `.reviewer` folder on a double-click. The
// renderer sends the artifact (`serializeReview`), parsed by the IPC row; main makes the folder's
// files with the converter `rvw unpack` uses (`filesOfLegacyArtifact`: a review opened from a
// JSON nested past the folder's depth is re-nested as the app draws it), reads them back strictly
// so a text the folder cannot hold is refused here with its place rather than written as a zip
// the app would refuse to open, seals them with their digest, and zips them deterministically.
// The Markdown export is a text and goes straight to disk.

/** The parented save sheet (a window-modal sheet on macOS, like the open dialog): the chosen path,
 * or null when it was dismissed. */
async function pickSavePath(defaultName: string, filters: FileFilter[]): Promise<string | null> {
  const options = { title: "Export Review", defaultPath: defaultName, filters };
  const owner = BrowserWindow.getFocusedWindow();
  const picked = await (owner === null
    ? dialog.showSaveDialog(options)
    : dialog.showSaveDialog(owner, options));
  return picked.canceled || picked.filePath === "" ? null : picked.filePath;
}

const CANCELED: ReviewSaveResponse = { ok: true, value: { kind: "canceled" } };
const WRITE_FAILED: ReviewSaveResponse = { ok: false, failure: { code: "writeFailed" } };

const MARKDOWN_FILTERS: FileFilter[] = [{ name: "Markdown", extensions: ["md"] }];

/** macOS matches only the last extension segment, so the sheet filters on `zip` and the name's
 * `.reviewer` is the pre-filled name's (and kept by `zipTarget` if the reader removed it). */
const ZIP_FILTERS: FileFilter[] = [{ name: "Reviewer review", extensions: ["zip"] }];

export async function saveReviewMarkdown(request: ReviewSaveRequest): Promise<ReviewSaveResponse> {
  const path = await pickSavePath(request.defaultName, MARKDOWN_FILTERS);
  if (path === null) {
    return CANCELED;
  }
  try {
    await writeFile(path, request.content, "utf8");
  } catch (error) {
    console.error("Review export write failed:", error);
    return WRITE_FAILED;
  }
  return { ok: true, value: { kind: "saved", path } };
}

/** The artifact as the sealed files of its folder, or the answer saying why a folder cannot hold
 * it. */
type ExportFiles = { ok: true; files: ReviewFiles } | { ok: false; response: ReviewSaveResponse };

function exportFiles(request: ReviewExportRequest): ExportFiles {
  const files = filesOfLegacyArtifact(request.artifact);
  const readBack = reviewFromFiles(files, "strict");
  if (!readBack.ok) {
    return { ok: false, response: notRepresentable(readBack.problems) };
  }
  const sealed = sealedFiles(files);
  return sealed.ok
    ? { ok: true, files: sealed.files }
    : { ok: false, response: notRepresentable(sealed.problems) };
}

function notRepresentable(problems: readonly ReviewFileProblem[]): ReviewSaveResponse {
  const problem = problems[0];
  const reason =
    problem === undefined
      ? "a text in it cannot be written to a file."
      : `${problem.file}:${problem.line}:${problem.column} ${describeReviewFileProblem(problem)}`;
  return { ok: false, failure: { code: "notRepresentable", reason } };
}

/** Where the zip goes: the picked path when it is named like one (`x.reviewer.zip`), else the
 * same name with `.reviewer.zip` in place of a bare `.zip`, because a zip named any other way is
 * one the app's own open refuses. `confirmed` says whether the sheet asked about replacing it. */
function zipTarget(picked: string): { path: string; confirmed: boolean } {
  return reviewKindOf(picked) === "zip"
    ? { path: picked, confirmed: true }
    : { path: `${picked.replace(/\.zip$/u, "")}${reviewSuffix("zip")}`, confirmed: false };
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

export async function saveReviewZip(request: ReviewExportRequest): Promise<ReviewSaveResponse> {
  // Before the sheet: a review a folder cannot hold asks for no place to put it.
  const prepared = exportFiles(request);
  if (!prepared.ok) {
    return prepared.response;
  }
  const picked = await pickSavePath(request.defaultName, ZIP_FILTERS);
  if (picked === null) {
    return CANCELED;
  }
  const target = zipTarget(picked);
  // The zip's one top folder is named for the file, as Finder's Compress names it, so Archive
  // Utility gives back `x.reviewer`.
  const zipped = zipReview(prepared.files, basename(target.path).slice(0, -".zip".length));
  if (!zipped.ok) {
    console.error(`Review export refused: ${zipped.code}`);
    return WRITE_FAILED;
  }
  // A name the reader did not confirm replacing is never replaced.
  if (!target.confirmed && (await exists(target.path))) {
    console.error("Review export target exists and was not confirmed.");
    return WRITE_FAILED;
  }
  // Temp file, then rename over the target, so a failed write leaves whatever was there before
  // rather than half a zip. The sheet already asked about replacing the picked file.
  const temp = join(dirname(target.path), `.${basename(target.path)}-${randomUUID()}`);
  try {
    await writeFile(temp, zipped.bytes, { flag: "wx" });
    await rename(temp, target.path);
  } catch (error) {
    console.error("Review export write failed:", error);
    await rm(temp, { force: true }).catch(() => {});
    return WRITE_FAILED;
  }
  return { ok: true, value: { kind: "saved", path: target.path } };
}

export function registerReviewSaveHandlers(): void {
  registerIpcHandler(IpcChannel.reviewSaveZip, saveReviewZip);
  registerIpcHandler(IpcChannel.reviewSaveMarkdown, saveReviewMarkdown);
}
