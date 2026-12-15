import type { ReviewSourceFailure } from "../src/shared/node/review-store/limits";
import { reviewKindOf } from "../src/shared/review-kind";
import type { CliError } from "./errors";

export function sourceError(path: string, failure: ReviewSourceFailure): CliError {
  const unreadable = (detail: string): CliError => ({
    code: "artifactUnreadable",
    message: `cannot read ${path}: ${detail}`,
  });
  switch (failure.code) {
    case "wrongExtension":
      return {
        code: "badArtifactPath",
        message: `${path} is not a review: the name must end .reviewer or .reviewer.zip`,
      };
    case "wrongType":
      return {
        code: "badArtifactPath",
        message: `${path} is not what its name says: a .reviewer is a folder, a .reviewer.zip a file`,
      };
    case "notFound":
      return unreadable("no such file or folder");
    case "unreadable":
      return unreadable(failure.errno ?? "the read failed");
    case "tooLarge":
      return unreadable(`it is past the 32 MiB a review may hold (${failure.measure})`);
    case "tooManyEntries":
      return unreadable("it holds more entries than a review may");
    case "tooDeep":
      return unreadable(`${failure.name} nests deeper than a review's layers can`);
    case "symlinkInside":
      return unreadable(
        `${failure.name} is a symbolic link, and nothing inside a review may be one`,
      );
    case "specialFile":
      return unreadable(`${failure.name} is not a regular file`);
    case "changedWhileReading":
      return unreadable(`${failure.name} changed while it was read; try again`);
    case "notAZip":
      return unreadable(`it is not a zip this reader takes (${failure.reason})`);
    case "badEntryName":
      return unreadable(`the entry ${failure.name} has a name no review holds (${failure.reason})`);
    case "duplicateEntry":
      return reviewKindOf(path) === "zip"
        ? unreadable(`the entry ${failure.name} is in the zip twice`)
        : unreadable(
            `the entry ${failure.name} is in the folder twice, under two spellings that differ only in case or Unicode form`,
          );
    case "encryptedEntry":
      return unreadable(`the entry ${failure.name} is encrypted`);
    case "unsupportedMethod":
      return unreadable(`the entry ${failure.name} is compressed with method ${failure.method}`);
    case "corruptEntry":
      return unreadable(`the entry ${failure.name} is corrupt (${failure.reason})`);
    case "manyTopFolders":
      return unreadable(
        `the zip holds more than one folder at its top (${failure.names.join(", ")})`,
      );
  }
}
