import { resolve } from "node:path";
import { describeProblem, problemOfIssue } from "../src/tools/review-validator";
import {
  parseArtifactTolerantly,
  type ReviewArtifact,
  type ReviewComment,
} from "../src/shared/review";
import type { ReviewLeftOut } from "../src/shared/review-left-out";
import {
  classifyPath,
  FINDING_SLUG,
  findingNameText,
  findingStems,
  LAYER_SLUG,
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
import { shownField } from "./shown-text";
import { defaultReviewPath, readCliReview, type CliReview } from "./review-source";

// A review read for the verbs that only read one — `rvw show`, `rvw brief` and `rvw carry` — as
// its findings, each under its id, its layers, and what its diff is cut from.
//
// A finding's id is its file's numeric prefix (`010` for `findings/010-rerun-discards.md`), in a
// draft and in a sealed folder or zip alike, because that is the name an agent sees in the folder
// and types back; its whole name is the file's stem. A `.reviewer.json` has no files, so its
// findings carry the names `filesOfArtifact` would give them, which is the file `rvw unpack` writes
// each one under. One id and one name, read by one lookup (`cli/entry-id.ts`), so `show`, `brief`
// and `add evidence` name the same finding the same ways.
//
// A written review is read the way the app opens it: tolerantly, what this build does not know
// dropped and named (`leftOut`, said as a `warning:` line). These verbs read; they never author,
// so refusing a review over a key another build wrote, or an `Icon\r` Finder left in a folder, would
// leave a reader who can open it in the app unable to brief or carry it — and the re-review step
// carries whatever review the history names. A draft is read strictly first, because it is the
// author's, and `rvw show` says how many problems `rvw check` would list.

/** One finding, the whole name of its file (`015-halfway-finding`) and the id the verbs list it by
 * (that name's prefix, `015`). Either one names it to `rvw brief` (`entryById`). */
export type IdentifiedFinding = {
  readonly id: string;
  readonly name: string;
  readonly comment: ReviewComment;
};

/** One layer under the whole name of its file or folder (`020-callers`) and its id, that name's
 * prefix (`020`): the id `rvw add layer --after` takes. A child's id and name are written below its
 * parent's (`020/010`, `020-callers/010-setup`), the way its file sits in the folder, so no two
 * rows of `rvw show` share an id. A `.reviewer.json`'s layers carry the names `rvw unpack` would
 * write them under, as its findings do. */
export type IdentifiedLayer = {
  readonly id: string;
  readonly name: string;
  readonly layer: FolderLayer;
  readonly children: readonly IdentifiedLayer[];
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
  /** The whole names of a draft's finding files that did not read, so a lookup can say a finding
   * is there and broken rather than absent; empty for every other form, which reads whole. */
  readonly unreadFindings: readonly string[];
  readonly layers: readonly IdentifiedLayer[];
  readonly origin: ReviewOrigin;
  /** What the tolerant read of a written review dropped; null when nothing, and for a draft. */
  readonly leftOut: ReviewLeftOut | null;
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
  const strict = await readCliReview(cwd, path);
  if (strict.kind === "cannotRun") {
    return strict;
  }
  if (strict.kind === "read") {
    return readable(path, strict.review);
  }
  const partly = await draftInProgress(
    cwd,
    path,
    strict.problems.length + (strict.overviewPending ? 1 : 0),
  );
  if (partly !== null) {
    return partly;
  }
  // Read again only when the strict read refused: one that passed has nothing to leave out.
  const read = await readCliReview(cwd, path, "tolerant");
  if (read.kind !== "read") {
    return read.kind === "cannotRun"
      ? read
      : {
          kind: "refused",
          path,
          lines: read.problems.map((problem) => locatedLine(locatedFileProblem(problem))),
        };
  }
  return readable(path, read.review);
}

/** A review that read, listed; a `.reviewer.json`'s text is parsed here, tolerantly. */
function readable(path: string, review: CliReview): ReadableReviewRead {
  switch (review.form) {
    case "json": {
      const parsed = parseArtifactTolerantly(review.text);
      if (!parsed.ok) {
        return {
          kind: "refused",
          path,
          lines: parsed.issues.map((issue) => shownField(describeProblem(problemOfIssue(issue)))),
        };
      }
      const { artifact } = parsed;
      return {
        kind: "read",
        review: {
          path,
          findings: jsonFindings(artifact.comments),
          unreadFindings: [],
          layers: jsonLayers(artifact.layers),
          origin: { form: "written", artifact },
          leftOut: parsed.leftOut,
          problems: 0,
        },
      };
    }
    case "draft":
    case "sealed": {
      const comments = review.form === "draft" ? review.comments : review.artifact.comments;
      const findings = identified(comments, review.locations);
      const layers = folderLayers(
        review.form === "draft" ? review.layers : review.artifact.layers,
        review.locations,
        "layers",
      );
      if (findings === null || layers === null) {
        return {
          kind: "cannotRun",
          error: { code: "internal", message: `${path}: an entry read from no file — a bug` },
        };
      }
      return {
        kind: "read",
        review: {
          path,
          findings,
          unreadFindings: [],
          layers,
          origin:
            review.form === "draft"
              ? { form: "draft", root: review.root, reviewJson: review.reviewJson }
              : { form: "written", artifact: review.artifact },
          leftOut: review.form === "draft" ? null : review.leftOut,
          // What `rvw check` would count: a draft with no overview yet has that one problem.
          problems: review.form === "draft" && review.overviewPending ? 1 : 0,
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
  const layers =
    entries === null ? null : folderLayers(entries.layers, entries.locations, "layers");
  if (findings === null || layers === null) {
    return null;
  }
  const read = new Set(findings.map((finding) => finding.name));
  return {
    kind: "read",
    review: {
      path,
      findings,
      unreadFindings: findingStems(draft.files.keys()).filter((stem) => !read.has(stem)),
      layers,
      origin: { form: "draft", root: draft.root, reviewJson: draft.reviewJson },
      leftOut: null,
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

/** Each layer under the name of the file or folder its label was read from, children within; null
 * when the read located a label in no layer file, which `readReviewFiles` never does. `field` is
 * the layers' path as the read's `locations` key it (`layers`, `layers[1].children`). */
function folderLayers(
  layers: readonly FolderLayer[],
  locations: FileLocations,
  field: string,
): IdentifiedLayer[] | null {
  const named: IdentifiedLayer[] = [];
  for (const [index, layer] of layers.entries()) {
    const path = classifyPath(locations.get(`${field}[${index}].label`)?.file ?? "");
    const own = path.kind === "layer" ? (path.stem ?? path.folders.at(-1)) : undefined;
    const children = folderLayers(layer.children, locations, `${field}[${index}].children`);
    if (path.kind !== "layer" || own === undefined || children === null) {
      return null;
    }
    const above = path.stem === null ? path.folders.slice(0, -1) : path.folders;
    named.push({
      id: [...above, own].map((part) => namePrefix(part)).join("/"),
      name: [...above, own].join("/"),
      layer,
      children,
    });
  }
  return named;
}

/** A `.reviewer.json`'s layers under the names `filesOfArtifact` writes them as, level by level. */
function jsonLayers(layers: readonly FolderLayer[], above = ""): IdentifiedLayer[] {
  const names = numberedNames(
    layers.map((layer) => layer.label),
    LAYER_SLUG,
  );
  return layers.map((layer, index) => {
    const name = `${above}${names[index] ?? ""}`;
    return {
      id: name
        .split("/")
        .map((part) => namePrefix(part))
        .join("/"),
      name,
      layer,
      children: jsonLayers(layer.children, `${name}/`),
    };
  });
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
