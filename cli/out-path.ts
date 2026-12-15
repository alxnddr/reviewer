import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { REVIEW_JSON } from "../src/shared/review-files/names";
import { reviewKindOf } from "../src/shared/review-kind";
import type { CliError } from "./errors";
import { isDraftFolder } from "./review-source";

export function outInsideReview(out: string): CliError | null {
  const enclosing = enclosingReview(out);
  return enclosing === null
    ? null
    : {
        code: "flagConflict",
        message: `--out ${out} is inside the review folder ${enclosing}, which holds only a review's own files — write it elsewhere`,
      };
}

function enclosingReview(given: string): string | null {
  const path = landingPath(given);
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
    if (
      isDraftFolder(dir) ||
      (reviewKindOf(dir) === "folder" && existsSync(join(dir, REVIEW_JSON)))
    ) {
      return dir;
    }
  }
  return null;
}

function landingPath(path: string): string {
  const created: string[] = [];
  let existing = path;
  while (!existsSync(existing) && dirname(existing) !== existing) {
    created.unshift(basename(existing));
    existing = dirname(existing);
  }
  try {
    return join(realpathSync(existing), ...created);
  } catch {
    return path;
  }
}
