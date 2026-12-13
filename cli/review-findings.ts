import { resolve } from "node:path";
import { describeProblem, parseReviewArtifact } from "../src/tools/review-validator";
import type { ReviewArtifact, ReviewComment } from "../src/shared/review";
import {
  classifyPath,
  FINDING_SLUG,
  findingNameText,
  namePrefix,
  numberedNames,
} from "../src/shared/review-files/names";
import {
  readDraftEntries,
  type FileLocations,
  type FolderLayer,
} from "../src/shared/review-files/read";
import type { DraftReviewJson } from "../src/shared/review-files/review-json";
import { EXIT_PROBLEMS, type LocalContext } from "./context";
import { openDraft } from "./draft";
import type { CliError } from "./errors";
import { locatedFileProblem, locatedLine } from "./located";
import { defaultReviewPath, readCliReview } from "./review-source";

// A review read for the verbs that only read one — `rvw show`, `rvw brief` and `rvw carry` — as
// its findings, each under its id, its layers, and what its diff is cut from.
//
// A finding's id is its file's numeric prefix (`010` for `findings/010-rerun-discards.md`), in a
// draft and in a sealed folder or zip alike, because that is the name an agent sees in the folder
// and types back; its whole name is the file's stem. A `.reviewer.json` has no files, so its
// findings carry the names `filesOfArtifact` would give them, which is the file `rvw unpack` writes
// each one under. One id and one name, read by one lookup (`cli/entry-id.ts`), so `show`, `brief`
// and `add evidence` name the same finding the same ways.

/** One finding, the whole name of its file (`015-halfway-finding`) and the id the verbs list it by
 * (that name's prefix, `015`). Either one names it to `rvw brief` (`entryById`). */
export type IdentifiedFinding = {
  readonly id: string;
  readonly name: string;
  readonly comment: ReviewComment;
};

/** What a review's diff is cut from: a draft's pinned commits, or a written review's refs and
 * whatever patch it embeds. */
export type ReviewOrigin =
  | { readonly form: "draft"; readonly root: string; readonly reviewJson: DraftReviewJson }
  | { readonly form: "written"; readonly artifact: ReviewArtifact };

export type ReadableReview = {
  /** The path as the caller named it, or the draft found when it named none. */
  readonly path: string;
  readonly findings: readonly IdentifiedFinding[];
  readonly layers: readonly FolderLayer[];
  readonly origin: ReviewOrigin;
  /** How many problems `rvw check` would report: a draft is listed while it is being written,
   * with what reads; every other form is listed only when it reads whole, so this is 0. */
  readonly problems: number;
};

export type ReadableReviewRead =
  | { readonly kind: "read"; readonly review: ReadableReview }
  /** The review is there and does not read: its problems, one line each, for exit 1. */
  | { readonly kind: "refused"; readonly path: string; readonly lines: readonly string[] }
  | { readonly kind: "cannotRun"; readonly error: CliError };

/** Reads the review at `given`, or with none the draft `rvw check` would read. */
export async function readReviewForReading(
  env: NodeJS.ProcessEnv,
  cwd: string,
  given: string | undefined,
): Promise<ReadableReviewRead> {
  let path = given;
  if (path === undefined) {
    const found = defaultReviewPath(env, cwd, undefined);
    if (!found.ok) {
      return { kind: "cannotRun", error: found.error };
    }
    path = found.path;
  }
  const read = await readCliReview(cwd, path);
  if (read.kind === "cannotRun") {
    return read;
  }
  if (read.kind === "refused") {
    const partly = await draftInProgress(cwd, path, read.problems.length);
    return (
      partly ?? {
        kind: "refused",
        path,
        lines: read.problems.map((problem) => locatedLine(locatedFileProblem(problem))),
      }
    );
  }
  const { review } = read;
  switch (review.form) {
    case "json": {
      const parsed = parseReviewArtifact(review.text);
      if (!parsed.ok) {
        return { kind: "refused", path, lines: parsed.problems.map(describeProblem) };
      }
      const { artifact } = parsed;
      return {
        kind: "read",
        review: {
          path,
          findings: jsonFindings(artifact.comments),
          layers: artifact.layers,
          origin: { form: "written", artifact },
          problems: 0,
        },
      };
    }
    case "draft":
    case "sealed": {
      const comments = review.form === "draft" ? review.comments : review.artifact.comments;
      const findings = identified(comments, review.locations);
      if (findings === null) {
        return {
          kind: "cannotRun",
          error: { code: "internal", message: `${path}: a finding read from no file — a bug` },
        };
      }
      return {
        kind: "read",
        review: {
          path,
          findings,
          layers: review.form === "draft" ? review.layers : review.artifact.layers,
          origin:
            review.form === "draft"
              ? { form: "draft", root: review.root, reviewJson: review.reviewJson }
              : { form: "written", artifact: review.artifact },
          problems: 0,
        },
      };
    }
  }
}

/** A draft the strict read refused, listed by what of it reads (`readDraftEntries`), with how many
 * problems that read had; null when `path` is no draft or its `review.json` does not read, which
 * stays a refusal. A draft is the one form an agent reads while still writing it, and `rvw init`'s
 * empty title alone would otherwise hide every finding it has written. */
async function draftInProgress(
  cwd: string,
  path: string,
  problems: number,
): Promise<ReadableReviewRead | null> {
  const opened = await openDraft(resolve(cwd, path));
  if (!opened.ok) {
    return null;
  }
  const { draft } = opened;
  const entries = readDraftEntries(draft.files);
  const findings = entries === null ? null : identified(entries.comments, entries.locations);
  if (entries === null || findings === null) {
    return null;
  }
  return {
    kind: "read",
    review: {
      path,
      findings,
      layers: entries.layers,
      origin: { form: "draft", root: draft.root, reviewJson: draft.reviewJson },
      problems,
    },
  };
}

/** Each comment under the prefix of the file its body was read from; null when the read located
 * one in no finding file, which `readReviewFiles` never does. */
function identified(
  comments: readonly ReviewComment[],
  locations: FileLocations,
): IdentifiedFinding[] | null {
  const findings: IdentifiedFinding[] = [];
  for (const [index, comment] of comments.entries()) {
    const path = classifyPath(locations.get(`comments[${index}].body`)?.file ?? "");
    if (path.kind !== "finding") {
      return null;
    }
    findings.push({ id: namePrefix(path.stem), name: path.stem, comment });
  }
  return findings;
}

/** A `.reviewer.json`'s comments under the names `rvw unpack` writes them as (`filesOfArtifact`'s
 * `numberedNames`), so its ids and whole names are the ones its folder form would have. */
function jsonFindings(comments: readonly ReviewComment[]): IdentifiedFinding[] {
  const names = numberedNames(
    comments.map((comment) => findingNameText(comment.body)),
    FINDING_SLUG,
  );
  return comments.map((comment, index) => {
    const name = names[index] ?? "";
    return { id: namePrefix(name), name, comment };
  });
}

/** A review that does not read, as every reading verb reports it: exit 1, the count, then each
 * problem where it sits, the way `rvw check` prints them. */
export function writeUnreadable(
  context: LocalContext,
  path: string,
  lines: readonly string[],
): void {
  context.process.exitCode = EXIT_PROBLEMS;
  context.process.stderr.write(`${path}: ${lines.length} problem(s) — it does not read\n`);
  for (const line of lines) {
    context.process.stderr.write(`${line}\n`);
  }
}
