import { assertNever } from "../../../shared/assert";
import type { RefusedEntryReason, ReviewOpenFailure } from "../../../shared/review-ipc";
import { reviewSuffix } from "../../../shared/review-kind";
import { gitFailureMessage } from "./git-failure-message";
import { shortRef } from "./refs";

export function reviewOpenFailureMessage(failure: ReviewOpenFailure): string {
  switch (failure.code) {
    case "wrongExtension":
      return `That is not a review: open a ${reviewSuffix("folder")} folder or a ${reviewSuffix("zip")}.`;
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
      return `That file is not a valid review: ${failure.reason}`;
    case "repoUnavailable":
      return `That review's repository could not be opened. ${gitFailureMessage(failure.reason)}`;
    case "refsUnavailable":
      return `That review's commits are not in its repository (${failure.missing.map(shortRef).join(", ")}). Fetch them, or locate the checkout that has them.`;
    case "patchMismatch":
      return "That repository has the review's commits, but not the diff the review carries — its branch has moved since. The review stays on its own copy of the diff.";
    default:
      return assertNever(failure);
  }
}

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
