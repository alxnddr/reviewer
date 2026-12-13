import { assertNever } from "../../../shared/assert";
import type { RefusedEntryReason, ReviewOpenFailure } from "../../../shared/review-ipc";
import { reviewSuffix } from "../../../shared/review-kind";
import { gitFailureMessage } from "./git-failure-message";
import { shortRef } from "./refs";

/** User-facing sentence for each ReviewOpenFailure code. The open path maps every
 * bad path/artifact — and every repo an artifact names that git will not open — to
 * one of these, so the renderer only ever shows a known, typed reason, never a raw
 * error. */
export function reviewOpenFailureMessage(failure: ReviewOpenFailure): string {
  switch (failure.code) {
    case "wrongExtension":
      return `That is not a review: open a ${reviewSuffix("folder")} folder, a ${reviewSuffix("zip")} or a ${reviewSuffix("json")}.`;
    case "fileNotFound":
      return "That review could not be found.";
    case "wrongType":
      return failure.expected === "folder"
        ? `That is named like a review folder (${reviewSuffix("folder")}) but is not a folder.`
        : "That is named like a review file but is a folder.";
    case "tooLarge":
      return "That review is too large to open.";
    case "unreadable":
      return "That review could not be read.";
    case "tooManyEntries":
      return "That review holds more files than any review does, so it was not opened.";
    case "refusedEntry":
      return `That review was not opened: ${refusedEntrySentence(failure.reason)} (${failure.name}).`;
    case "notAZip":
      return failure.reason === "manyFolders"
        ? "That zip holds more than one folder, so it is not one review."
        : "That is not a zip file this app can read.";
    case "invalidContent":
      // The file *was* read, so the reader can go and fix it — the schema's own account of
      // the first thing it objected to names the field, the way the git layer's sentence
      // names the path below.
      return `That file is not a valid review: ${failure.reason}`;
    case "repoUnavailable":
      // The review is fine; the repository it names is the problem — say so, then
      // let the git layer's own sentence name the path it refused.
      return `That review's repository could not be opened. ${gitFailureMessage(failure.reason)}`;
    case "refsUnavailable":
      // The repository is fine; the commits are not in it yet. Name them, so the reader knows
      // what to fetch rather than which directory to doubt.
      return `That review's commits are not in its repository (${failure.missing.map(shortRef).join(", ")}). Fetch them, or locate the checkout that has them.`;
    case "patchMismatch":
      return "That repository has the review's commits, but not the diff the review carries — its branch has moved since. The review stays on its own copy of the diff.";
    default:
      return assertNever(failure);
  }
}

/** What is wrong with the one entry of a folder or zip the reading shell refused. A switch with no
 * default, so a new reason is a compile error until it can be said. */
function refusedEntrySentence(reason: RefusedEntryReason): string {
  switch (reason) {
    case "tooDeep":
      return "it nests folders deeper than a review does";
    case "link":
      return "it holds a symbolic link, which a review never follows";
    case "special":
      return "it holds something that is not a file or a folder";
    case "badName":
      return "it holds a name that points outside the review";
    case "duplicate":
      return "it holds two names that are one file on a Mac";
    case "encrypted":
      return "it holds an encrypted entry";
    case "unsupportedMethod":
      return "it holds an entry compressed in a way this app does not read";
    case "corrupt":
      return "it holds an entry that is damaged";
    case "changed":
      return "a file in it changed while it was being read; try again";
  }
}

/** Whether Locate Repository… can answer a failure: the review itself was fine and only its
 * repository was not where it said. A value-returning switch with no default, so a new failure
 * code has to take a side instead of silently offering no way forward. */
export function failureInvitesLocate(failure: ReviewOpenFailure): boolean {
  switch (failure.code) {
    case "wrongExtension":
    case "fileNotFound":
    case "wrongType":
    case "tooLarge":
    case "unreadable":
    case "tooManyEntries":
    case "refusedEntry":
    case "notAZip":
    case "invalidContent":
      return false;
    case "repoUnavailable":
    case "refsUnavailable":
    case "patchMismatch":
      return true;
  }
}
