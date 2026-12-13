import { existsSync, realpathSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { errorMessage } from "../src/shared/errors";
import type { ReviewArtifact, ReviewComment, ReviewOverview } from "../src/shared/review";
import { readFrontMatter, type FrontMatter } from "../src/shared/review-files/front-matter";
import { REVIEW_JSON, REVIEW_MD, type ReviewFiles } from "../src/shared/review-files/names";
import type { ReadMode, ReviewFileProblem } from "../src/shared/review-files/problems";
import {
  OverviewKeys,
  readReviewFiles,
  reviewFromFiles,
  type FileLocations,
  type FolderLayer,
} from "../src/shared/review-files/read";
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
  /** review.md still holds `rvw init`'s placeholder: no overview written yet, which `check` and
   * `emit` report as the one problem `noOverview` instead of the schema's error about an empty
   * title. `overview` is then null. */
  readonly overviewPending: boolean;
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
  /** The files are there and the format refuses them: review problems, exit 1. `overviewPending`
   * as on `DraftFolder`: one more problem, `NO_OVERVIEW_PROBLEM`, for the verb to add.
   * `overviewProblems` are the gate's rule on review.md's own keys, which a refused read never
   * hands the gate (`overviewKeyProblems`), for the verbs that gate (`check`, `emit`) to add. */
  | {
      readonly kind: "refused";
      readonly problems: readonly ReviewFileProblem[];
      readonly overviewPending: boolean;
      readonly overviewProblems: readonly LocatedProblem[];
    }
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
  // A draft is read without `rvw init`'s placeholder review.md, which is "not written yet" rather
  // than an overview with an empty title; a sealed review is read whole, placeholder or not.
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

/** Why `out` may not be written: it is inside a review folder (`enclosingReview`). Null when it
 * may. One sentence for `emit`, `unpack` and `pack`, which each write a review at an `--out`. */
export function outInsideReview(out: string): CliError | null {
  const enclosing = enclosingReview(out);
  return enclosing === null
    ? null
    : {
        code: "flagConflict",
        message: `--out ${out} is inside the review folder ${enclosing}, which holds only a review's own files — write it elsewhere`,
      };
}

/** The review folder `path` would be written inside — a draft at `.rvw/review/` or a `.reviewer`
 * folder above it — or null. A review folder holds only the names its grammar reads, so a review
 * written into one (`emit --out .rvw/review/x.reviewer`) turns the folder it lands in into one
 * `check` refuses file by file. Judged where the write would land, not where the path's spelling
 * points: a symbolic link on the way (`--out link/x.reviewer`, the link to `.rvw/review`) is
 * resolved first, through the nearest part of the path that exists, since the rest does not yet. */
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

/** `path` with the longest part of it that exists resolved to its real path, and the rest, which a
 * write would create, appended as spelt. A part that cannot be resolved (no permission) leaves the
 * path as given: the write itself then fails or lands where the spelling says. */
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
      // A zip can hold one name twice; a folder's listing cannot, so there it is two spellings
      // that fold to one name (case, or Unicode form), which a case-insensitive disk would merge.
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

/** What a draft's review.md holds: nothing, `rvw init`'s placeholder, an overview someone wrote, or
 * text that does not read. `add overview` writes over the placeholder freely, and `check` and `emit`
 * read the placeholder as "no overview yet", one problem rather than the schema's length error. */
export type ExistingOverview =
  | { readonly kind: "none" }
  /** `rvw init`'s: an empty title and nothing else, there to be written over. */
  | { readonly kind: "placeholder" }
  | {
      readonly kind: "authored";
      readonly title: string;
      readonly verdict: string | undefined;
      readonly because: string | undefined;
      readonly about: string | undefined;
      readonly body: string;
    }
  /** It does not read as front matter at all: `check` says why. */
  | { readonly kind: "unreadable" };

/** review.md's front matter and body, read without the strict read's judgement of either: absent,
 * not front matter at all, or its entries as written. */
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

/** A front-matter key's value as written, when it is one line of text. */
function textOf(entries: FrontMatter, key: string): string | undefined {
  const entry = entries.get(key);
  return entry?.value.kind === "text" ? entry.value.value : undefined;
}

/** review.md as its front matter and body say, read only as far as telling `rvw init`'s placeholder
 * from an overview someone wrote: the strict read refuses the placeholder's empty title, so it
 * cannot be the one asked. */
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

/** The gate's rule on the overview's own keys (`validateOverview`: a because needs a verdict),
 * judged on review.md's front matter as written and located at the `because` line. The gate judges
 * it on an overview that reads; a review.md the strict read refuses never reaches the gate, and one
 * with no body yet is the common case, written by `add overview --title` before the findings are
 * in. So `add overview` asks this of the text it is about to write, and `check` and `emit` of a
 * folder whose read refused, and the rule is said whether or not the body exists. Empty when
 * review.md is absent or is not front matter: the read's own problem says that. */
export function overviewKeyProblems(files: ReviewFiles): LocatedProblem[] {
  const read = overviewText(files);
  if (read.kind !== "read") {
    return [];
  }
  // A key written in any form counts as there: a verdict written as a list is refused by its own
  // problem, and is no missing verdict.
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

/** The one problem a draft whose review.md is still `rvw init`'s placeholder has about its overview:
 * the skill writes the overview last, so this is where a draft being written stands, and `check`
 * says it in one line and goes on to report the rest. */
export const NO_OVERVIEW_PROBLEM = {
  file: REVIEW_MD,
  line: 1,
  column: 1,
  kind: "noOverview",
  message:
    "no overview yet — write it last: rvw add overview --title 'The change in one line' < overview.md",
} as const;
