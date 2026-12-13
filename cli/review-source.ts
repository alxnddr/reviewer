import { existsSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { errorMessage } from "../src/shared/errors";
import type { ReviewArtifact, ReviewComment, ReviewOverview } from "../src/shared/review";
import { REVIEW_JSON, type ReviewFiles } from "../src/shared/review-files/names";
import type { ReadMode, ReviewFileProblem } from "../src/shared/review-files/problems";
import {
  readReviewFiles,
  reviewFromFiles,
  type FileLocations,
  type FolderLayer,
} from "../src/shared/review-files/read";
import { isDraft, type DraftReviewJson } from "../src/shared/review-files/review-json";
import type { ReviewLeftOut } from "../src/shared/review-left-out";
import { reviewKindOf } from "../src/shared/review-kind";
import { readFolder } from "../src/shared/node/review-store/folder";
import type { ReviewSourceFailure } from "../src/shared/node/review-store/limits";
import { readReviewSource, type DigestStatus } from "../src/shared/node/review-store/read";
import { digestOf } from "../src/shared/node/review-store/write";
import type { CliError } from "./errors";
import { git } from "./git";

// What `rvw` is pointed at, read and told apart. A review now comes in four forms, and the verbs
// that read one (`check`, `emit`, `unpack`, `pack`) all start here:
//
//   - a **draft** folder, which `rvw init` writes at `.rvw/review/` in the checkout: refs pinned
//     to commits, layers that may name whole files, no `reviewedHead`;
//   - a **sealed** review, a `.reviewer` folder or its `.reviewer.zip`, which `rvw emit` writes;
//   - a legacy `.reviewer.json`, read as JSON bytes, because its problems are JSON paths and the
//     verbs that read it keep the JSON reading they always had.
//
// A folder is told a draft or sealed by its `review.json` (`pinned` or not), never by its name: a
// draft may sit anywhere `--draft` or a path says, and a sealed folder may have lost its suffix
// on the way. The disk is read by the shared shells (`shared/node/review-store/`), under every
// cap they hold a review to, and the files by the shared core in strict mode by default, because
// the reader here is usually the author, who can fix what the format has no place for. The verbs
// that only read a written review (`cli/review-findings.ts`) ask for `tolerant`, as the app opens.

/** Where `rvw init` writes the draft, under the checkout's toplevel. Excluded from git through
 * `info/exclude` (`cli/draft.ts`), so it never shows as untracked work. */
export const DRAFT_DIR = join(".rvw", "review");

/** A draft folder, read: its pins and everything the author wrote, with where each field's text
 * starts for the gate's problems. */
export type DraftFolder = {
  readonly form: "draft";
  readonly root: string;
  readonly reviewJson: DraftReviewJson;
  readonly overview: ReviewOverview | null;
  readonly layers: FolderLayer[];
  readonly comments: ReviewComment[];
  readonly locations: FileLocations;
};

/** A sealed folder or zip, read into the artifact it spells. */
export type SealedReview = {
  readonly form: "sealed";
  readonly kind: "folder" | "zip";
  readonly path: string;
  readonly artifact: ReviewArtifact;
  /** What a tolerant read dropped and named; null when nothing, and always for a strict read. */
  readonly leftOut: ReviewLeftOut | null;
  readonly locations: FileLocations;
  readonly digest: DigestStatus;
  readonly files: ReviewFiles;
};

/** A `.reviewer.json`, as its text. */
export type JsonReview = { readonly form: "json"; readonly path: string; readonly text: string };

export type CliReview = DraftFolder | SealedReview | JsonReview;

export type CliReviewRead =
  | { readonly kind: "read"; readonly review: CliReview }
  /** The files are there and the format refuses them: review problems, exit 1. */
  | { readonly kind: "refused"; readonly problems: readonly ReviewFileProblem[] }
  /** Nothing to judge: exit 2. */
  | { readonly kind: "cannotRun"; readonly error: CliError };

/** Decoded the way the app has always read a `.reviewer.json`: a byte order mark is kept for the
 * JSON parse to refuse in its own words. */
const jsonDecoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** Reads the review at `path`, resolved against `cwd`. A path whose name says no kind is read as
 * a folder when it is one, which is how a draft at `.rvw/review/` is named. `mode` is how a folder's
 * or a zip's files are read; a `.reviewer.json` is handed back as text whatever it is. */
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
  if (source.kind === "json") {
    return {
      kind: "read",
      review: { form: "json", path: absolute, text: jsonDecoder.decode(source.bytes) },
    };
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
          message: `${absolute} is not a review: name a .reviewer folder, a .reviewer.zip, a .reviewer.json, or a draft folder`,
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
  const read = readReviewFiles(files, mode);
  if (!read.ok) {
    return { kind: "refused", problems: read.problems };
  }
  if (isDraft(read.reviewJson)) {
    return {
      kind: "read",
      review: {
        form: "draft",
        root: path,
        reviewJson: read.reviewJson,
        overview: read.overview,
        layers: read.layers,
        comments: read.comments,
        locations: read.locations,
      },
    };
  }
  const sealed = reviewFromFiles(files, mode);
  if (!sealed.ok) {
    return { kind: "refused", problems: sealed.problems };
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

/** Where the review a path-less verb means sits: `cwd` itself when it is a `.reviewer` folder or
 * a draft at `.rvw/review/`, else the draft at `.rvw/review/` in the checkout `repo` (or `cwd`)
 * belongs to. A draft that is not there is `noDraft`, naming where it was looked for and how to
 * make one.
 *
 * Not "any folder holding a `review.json`": that name is common enough that a repository whose
 * root tracks one was read as a review from its root, its work tree walked as review files, and
 * the real draft at `.rvw/review/` ignored. */
export function defaultReviewPath(
  env: NodeJS.ProcessEnv,
  cwd: string,
  repo: string | undefined,
): { ok: true; path: string } | { ok: false; error: CliError } {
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

/** Whether `dir` is a draft where `rvw init` writes one, which may also be a checkout that is no
 * longer a git repository (a copied tree). */
function isDraftFolder(dir: string): boolean {
  return dir.endsWith(`${sep}${DRAFT_DIR}`) && existsSync(join(dir, REVIEW_JSON));
}

/** A shell's refusal as the sentence and code a caller reads. */
export function sourceError(path: string, failure: ReviewSourceFailure): CliError {
  const unreadable = (detail: string): CliError => ({
    code: "artifactUnreadable",
    message: `cannot read ${path}: ${detail}`,
  });
  switch (failure.code) {
    case "wrongExtension":
      return {
        code: "badArtifactPath",
        message: `${path} is not a review: the name must end .reviewer, .reviewer.zip or .reviewer.json`,
      };
    case "wrongType":
      return {
        code: "badArtifactPath",
        message: `${path} is not what its name says: a .reviewer is a folder, a .reviewer.zip or .reviewer.json a file`,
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
      return unreadable(`the entry ${failure.name} is in the zip twice`);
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
