import { existsSync, realpathSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { errorMessage } from "../src/shared/errors";
import type { ReviewArtifact, ReviewComment, ReviewOverview } from "../src/shared/review";
import { readFrontMatter, type FrontMatter } from "../src/shared/review-files/front-matter";
import { REVIEW_JSON, REVIEW_MD, type ReviewFiles } from "../src/shared/review-files/names";
import type { ReadMode, ReviewFileProblem } from "../src/shared/review-files/problems";
import { OverviewKeys } from "../src/shared/review-files/keys";
import { readReviewFiles, reviewFromFiles } from "../src/shared/review-files/read";
import type { FolderLayer } from "../src/shared/review-files/read-layers";
import type { FileLocations } from "../src/shared/review-files/reading";
import { isDraft, type DraftReviewJson } from "../src/shared/review-files/review-json";
import { decodeText, splitFrontMatter } from "../src/shared/review-files/text";
import type { ReviewLeftOut } from "../src/shared/review-left-out";
import { reviewKindOf } from "../src/shared/review-kind";
import { readFolder } from "../src/shared/node/review-store/folder";
import type { ReviewSourceFailure } from "../src/shared/node/review-store/limits";
import { readReviewSource, type DigestStatus } from "../src/shared/node/review-store/read";
import { digestOf } from "../src/shared/node/review-store/write";
import { validateOverview } from "../src/tools/review-validator";
import type { CliError } from "./errors";
import { git } from "./git";
import { locatedProblems, type LocatedProblem } from "./located";

export const DRAFT_DIR = join(".rvw", "review");

export type DraftFolder = {
  readonly form: "draft";
  readonly root: string;
  readonly reviewJson: DraftReviewJson;
  readonly overview: ReviewOverview | null;
  readonly overviewPending: boolean;
  readonly layers: FolderLayer[];
  readonly comments: ReviewComment[];
  readonly locations: FileLocations;
  readonly files: ReviewFiles;
};

export type SealedReview = {
  readonly form: "sealed";
  readonly kind: "folder" | "zip";
  readonly path: string;
  readonly artifact: ReviewArtifact;
  readonly leftOut: ReviewLeftOut | null;
  readonly locations: FileLocations;
  readonly digest: DigestStatus;
  readonly files: ReviewFiles;
};

export type CliReview = DraftFolder | SealedReview;

export type CliReviewRead =
  | { readonly kind: "read"; readonly review: CliReview }
  | {
      readonly kind: "refused";
      readonly problems: readonly ReviewFileProblem[];
      readonly overviewPending: boolean;
      readonly overviewProblems: readonly LocatedProblem[];
    }
  | { readonly kind: "cannotRun"; readonly error: CliError };

export async function readCliReview(
  cwd: string,
  path: string,
  mode: ReadMode = "strict",
): Promise<CliReviewRead> {
  const absolute = resolve(cwd, path);
  const kind = reviewKindOf(absolute);
  if (kind === null) {
    return await unnamedFolder(absolute, mode);
  }
  const source = await readReviewSource(absolute);
  if (!source.ok) {
    return { kind: "cannotRun", error: sourceError(absolute, source) };
  }
  return fromFiles(source.realPath, source.kind, source.files, mode);
}

async function unnamedFolder(absolute: string, mode: ReadMode): Promise<CliReviewRead> {
  let root;
  try {
    root = await realpath(absolute);
    const stats = await stat(root);
    if (!stats.isDirectory()) {
      return {
        kind: "cannotRun",
        error: {
          code: "badArtifactPath",
          message: `${absolute} is not a review: name a .reviewer folder, a .reviewer.zip, or a draft folder`,
        },
      };
    }
  } catch (error) {
    return {
      kind: "cannotRun",
      error: {
        code: "artifactUnreadable",
        message: `cannot read ${absolute}: ${errorMessage(error)}`,
      },
    };
  }
  const folder = await readFolder(root);
  if (!folder.ok) {
    return { kind: "cannotRun", error: sourceError(root, folder) };
  }
  return fromFiles(root, "folder", folder.files, mode);
}

function fromFiles(
  path: string,
  kind: "folder" | "zip",
  files: ReviewFiles,
  mode: ReadMode,
): CliReviewRead {
  const pending = existingOverview(files).kind === "placeholder";
  const withoutPlaceholder = new Map([...files].filter(([name]) => !pending || name !== REVIEW_MD));
  const draftRead = readReviewFiles(withoutPlaceholder, mode);
  const read =
    pending && draftRead.ok && !isDraft(draftRead.reviewJson)
      ? readReviewFiles(files, mode)
      : draftRead;
  if (!read.ok) {
    return {
      kind: "refused",
      problems: read.problems,
      overviewPending: pending,
      overviewProblems: overviewKeyProblems(files),
    };
  }
  if (isDraft(read.reviewJson)) {
    return {
      kind: "read",
      review: {
        form: "draft",
        root: path,
        reviewJson: read.reviewJson,
        overview: read.overview,
        overviewPending: pending,
        layers: read.layers,
        comments: read.comments,
        locations: read.locations,
        files,
      },
    };
  }
  const sealed = reviewFromFiles(files, mode);
  if (!sealed.ok) {
    return {
      kind: "refused",
      problems: sealed.problems,
      overviewPending: false,
      overviewProblems: overviewKeyProblems(files),
    };
  }
  const { digest } = sealed.reviewJson;
  return {
    kind: "read",
    review: {
      form: "sealed",
      kind,
      path,
      artifact: sealed.artifact,
      leftOut: sealed.leftOut,
      locations: sealed.locations,
      digest: digest === undefined ? "absent" : digestOf(files) === digest ? "matches" : "differs",
      files,
    },
  };
}

export function defaultReviewPath(
  env: NodeJS.ProcessEnv,
  cwd: string,
  repo: string | undefined,
): { ok: true; path: string } | { ok: false; error: CliError } {
  // Not "any folder holding review.json": a repository root that tracks one is not a review.
  if (repo === undefined && (reviewKindOf(cwd) === "folder" || isDraftFolder(cwd))) {
    return { ok: true, path: cwd };
  }
  const toplevel = git(env, resolve(cwd, repo ?? "."), {
    subcommand: "rev-parse",
    args: ["--show-toplevel"],
  });
  if (!toplevel.ok) {
    return {
      ok: false,
      error: {
        code: "noDraft",
        message: `no draft: ${cwd} is not in a git checkout, so there is no .rvw/review/ to read — run rvw init in the checkout, or name a review`,
      },
    };
  }
  const path = join(toplevel.stdout.trim(), DRAFT_DIR);
  if (!existsSync(join(path, REVIEW_JSON))) {
    return {
      ok: false,
      error: {
        code: "noDraft",
        message: `no draft at ${path} — run rvw init to start one, or name a review`,
      },
    };
  }
  return { ok: true, path };
}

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

function isDraftFolder(dir: string): boolean {
  return dir.endsWith(`${sep}${DRAFT_DIR}`) && existsSync(join(dir, REVIEW_JSON));
}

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

export type ExistingOverview =
  | { readonly kind: "none" }
  | { readonly kind: "placeholder" }
  | {
      readonly kind: "authored";
      readonly title: string;
      readonly verdict: string | undefined;
      readonly because: string | undefined;
      readonly about: string | undefined;
      readonly body: string;
    }
  | { readonly kind: "unreadable" };

type OverviewText =
  | { readonly kind: "none" }
  | { readonly kind: "unreadable" }
  | {
      readonly kind: "read";
      readonly entries: FrontMatter;
      readonly unknownKeys: number;
      readonly body: string;
    };

function overviewText(files: ReviewFiles): OverviewText {
  const bytes = files.get(REVIEW_MD);
  if (bytes === undefined) {
    return { kind: "none" };
  }
  const decoded = decodeText(REVIEW_MD, bytes, "markdown");
  const split = decoded.ok ? splitFrontMatter(REVIEW_MD, decoded.text) : null;
  if (split === null || !split.ok) {
    return { kind: "unreadable" };
  }
  const keys = readFrontMatter(
    REVIEW_MD,
    split.split.yaml,
    new Set(Object.keys(OverviewKeys.shape)),
  );
  return keys.ok
    ? {
        kind: "read",
        entries: keys.entries,
        unknownKeys: keys.unknownKeys.length,
        body: split.split.text,
      }
    : { kind: "unreadable" };
}

function textOf(entries: FrontMatter, key: string): string | undefined {
  const entry = entries.get(key);
  return entry?.value.kind === "text" ? entry.value.value : undefined;
}

export function existingOverview(files: ReviewFiles): ExistingOverview {
  const read = overviewText(files);
  if (read.kind !== "read") {
    return read;
  }
  const { entries, body } = read;
  const title = textOf(entries, "title") ?? "";
  const verdict = textOf(entries, "verdict");
  const because = textOf(entries, "because");
  const about = textOf(entries, "about");
  const untouched =
    title === "" &&
    verdict === undefined &&
    because === undefined &&
    about === undefined &&
    body === "" &&
    read.unknownKeys === 0;
  return untouched
    ? { kind: "placeholder" }
    : { kind: "authored", title, verdict, because, about, body };
}

export function overviewKeyProblems(files: ReviewFiles): LocatedProblem[] {
  const read = overviewText(files);
  if (read.kind !== "read") {
    return [];
  }
  const written = (key: string): string | undefined =>
    read.entries.has(key) ? (textOf(read.entries, key) ?? "") : undefined;
  const problems = validateOverview({ verdict: written("verdict"), because: written("because") });
  const because = read.entries.get("because");
  return locatedProblems(problems, {
    locations: new Map(
      because === undefined
        ? []
        : [["overview.because", { file: REVIEW_MD, line: because.at.line }]],
    ),
    comments: [],
    layers: [],
    overviewBody: null,
  });
}

export const NO_OVERVIEW_PROBLEM = {
  file: REVIEW_MD,
  line: 1,
  column: 1,
  kind: "noOverview",
  message:
    "no overview yet — write it last: rvw add overview --title 'The change in one line' < overview.md",
} as const;
