import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { errorMessage } from "../src/shared/errors";
import type { filesOfArtifact } from "../src/shared/review-files/write";
import {
  sealedFiles,
  writeReviewFolder,
  writeReviewZip,
  type ReviewWrite,
} from "../src/shared/node/review-store/write";
import type { CliError } from "./errors";
import { locatedFileProblem, locatedLine } from "./located";

type Written = { ok: true } | { ok: false; error: CliError };

export async function writeSealed(
  out: string,
  kind: "folder" | "zip",
  files: ReturnType<typeof filesOfArtifact>,
): Promise<Written> {
  const sealed = sealedFiles(files);
  if (!sealed.ok) {
    return writeError(
      "internal",
      `the review's own review.json did not seal (${sealed.problems.map((problem) => locatedLine(locatedFileProblem(problem))).join("; ")}) — this is a bug`,
    );
  }
  try {
    mkdirSync(dirname(out), { recursive: true });
  } catch (error) {
    return {
      ok: false,
      error: { code: "writeFailed", message: `cannot write ${out}: ${errorMessage(error)}` },
    };
  }
  const written =
    kind === "folder"
      ? await writeReviewFolder(out, sealed.files)
      : await writeReviewZip(out, sealed.files);
  return writtenOrError(out, written);
}

function writeError(code: CliError["code"], message: string): Written {
  return { ok: false, error: { code, message } };
}

export function writtenOrError(out: string, written: ReviewWrite): Written {
  if (written.ok) {
    return { ok: true };
  }
  switch (written.code) {
    case "exists":
      return writeError(
        "outExists",
        `${out} already exists — a review is never replaced; remove it or pick another --out`,
      );
    case "wrongExtension":
      return writeError(
        "badArtifactPath",
        `${out} does not end with the suffix of the form being written`,
      );
    case "badEntryName":
      return writeError(
        "writeFailed",
        `cannot write ${out}: the file ${written.name} has a name no review holds (${written.reason})`,
      );
    case "writeFailed":
      return writeError(
        "writeFailed",
        `cannot write ${out}: ${written.errno ?? "the write failed"}`,
      );
    case "tooLarge":
    case "tooManyEntries":
    case "tooDeep":
    case "duplicateEntry":
      return writeError(
        "writeFailed",
        `cannot write ${out}: the review is past what a review file may hold (${written.code})`,
      );
  }
}
