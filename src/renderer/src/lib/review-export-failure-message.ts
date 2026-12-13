import { assertNever } from "../../../shared/assert";
import type { ReviewSaveFailure } from "../../../shared/review-ipc";

/** Why an export did not complete. Three origins the reviewer must be able to tell
 * apart: `write` is main's typed fs failure (the save sheet ran, the disk write
 * lost); `diffUnreadable` is a renderer-side stop — the on-screen diff had to be
 * re-read from git to embed a frozen patch (a commit-range or working-tree review)
 * and that read failed, so no artifact could be built and the sheet never opened;
 * `invalid` is the session serialized into something the strict artifact schema
 * refuses, with what it objected to first (`firstIssueReason`), so nothing is sent. */
export type ReviewExportFailure =
  | { kind: "write"; failure: ReviewSaveFailure }
  | { kind: "diffUnreadable" }
  | { kind: "invalid"; reason: string };

/** User-facing sentence for an export failure. Main maps any fs error to a
 * `ReviewSaveFailure` code before it crosses IPC, so the renderer only ever
 * shows a known, typed reason — never a raw write error or a leaked path. */
export function reviewExportFailureMessage(failure: ReviewExportFailure): string {
  switch (failure.kind) {
    case "write":
      switch (failure.failure.code) {
        case "writeFailed":
          return "The review could not be saved to that location.";
        case "notRepresentable":
          return `The review could not be exported as a folder: ${failure.failure.reason}`;
        default:
          return assertNever(failure.failure);
      }
    case "diffUnreadable":
      return "The current diff could not be read, so the review was not exported.";
    case "invalid":
      return `The review could not be exported: ${failure.reason}`;
    default:
      return assertNever(failure);
  }
}
