import { resolve } from "node:path";
import type { ReviewArtifact, ReviewComment } from "../src/shared/review";
import type { ReviewLeftOut } from "../src/shared/review-left-out";
import { classifyPath, findingStems, namePrefix } from "../src/shared/review-files/names";
import { readDraftEntries } from "../src/shared/review-files/read";
import type { FolderLayer } from "../src/shared/review-files/read-layers";
import type { FileLocations } from "../src/shared/review-files/reading";
import type { DraftReviewJson } from "../src/shared/review-files/review-json";
import { EXIT_PROBLEMS, type LocalContext } from "./context";
import { openDraft } from "./draft";
import type { CliError } from "./errors";
import { locatedFileProblem, locatedLine } from "./located";
import { defaultReviewPath, readCliReview, type CliReview } from "./review-source";

export type IdentifiedFinding = {
  readonly id: string;
  readonly name: string;
  readonly comment: ReviewComment;
};

export type IdentifiedLayer = {
  readonly id: string;
  readonly name: string;
  readonly layer: FolderLayer;
  readonly children: readonly IdentifiedLayer[];
};

export type ReviewOrigin =
  | { readonly form: "draft"; readonly root: string; readonly reviewJson: DraftReviewJson }
  | { readonly form: "written"; readonly artifact: ReviewArtifact };

export type ReadableReview = {
  readonly path: string;
  readonly findings: readonly IdentifiedFinding[];
  readonly unreadFindings: readonly string[];
  readonly layers: readonly IdentifiedLayer[];
  readonly origin: ReviewOrigin;
  readonly leftOut: ReviewLeftOut | null;
  readonly problems: number;
};

export type ReadableReviewRead =
  | { readonly kind: "read"; readonly review: ReadableReview }
  | { readonly kind: "refused"; readonly path: string; readonly lines: readonly string[] }
  | { readonly kind: "cannotRun"; readonly error: CliError };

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

function readable(path: string, review: CliReview): ReadableReviewRead {
  switch (review.form) {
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
          problems: review.form === "draft" && review.overviewPending ? 1 : 0,
        },
      };
    }
  }
}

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
