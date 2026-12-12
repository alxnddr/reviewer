import { readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { REVIEW_MAX_BYTES } from "../../shared/node/review-store/limits";
import { REVIEW_EXTENSION, REVIEW_REPO_SWITCH } from "../../shared/node/reviews-dir";
import { importReview, type ImportedReview, type ReviewStamp } from "../../shared/review";
import { errnoCode } from "../../shared/errors";
import type { ReviewOpenFailure } from "../../shared/review-ipc";

// The one seam all three open paths funnel through: a path — from a renderer drop,
// a dialog pick, or argv — is untrusted until every check here has passed, and no
// byte is read until the size cap has. Electron-free on purpose: dialog/CLI/
// `open-file` deliver a string; this turns a string into an `ImportedReview` or a
// typed failure, never a throw.

/** Byte cap checked against `stat.size`, so an over-cap artifact is rejected
 * before its bytes ever load. Defined beside the folder and zip readers' caps, which hold a
 * review of every kind to it; re-exported here for the readers that still import it from the
 * guard. */
export { REVIEW_MAX_BYTES };

export type ReviewImportResult =
  /** `path` is the artifact as this module resolved it — absolute, and with symlinks
   * followed. Returned rather than left to the caller to re-derive, because it is the key
   * the session is deduped by and the key its progress is stored under: two callers
   * canonicalizing a path two ways would quietly become two tabs over one review. */
  { ok: true; review: ImportedReview; path: string } | { ok: false; failure: ReviewOpenFailure };

export async function importReviewFromPath(
  rawPath: string,
  stamp: ReviewStamp,
): Promise<ReviewImportResult> {
  const path = resolve(rawPath);
  // Extension first, before touching disk: a `.txt` never reaches `stat`, `read`,
  // or `importReview`, so a mis-typed pick costs nothing and leaks nothing.
  if (!path.endsWith(REVIEW_EXTENSION)) {
    return { ok: false, failure: { code: "wrongExtension" } };
  }

  let stats;
  try {
    stats = await stat(path);
  } catch (error) {
    // Absence is a distinct answer from "exists and would not be read" — the reader who
    // picked a file that has since moved gets told that, not a generic unreadable.
    return {
      ok: false,
      failure: { code: errnoCode(error) === "ENOENT" ? "fileNotFound" : "unreadable" },
    };
  }
  if (!stats.isFile()) {
    return { ok: false, failure: { code: "unreadable" } };
  }
  if (stats.size > REVIEW_MAX_BYTES) {
    return { ok: false, failure: { code: "tooLarge" } };
  }

  let bytes: string;
  try {
    bytes = await readFile(path, "utf8");
  } catch {
    return { ok: false, failure: { code: "unreadable" } };
  }

  const imported = importReview(bytes, stamp);
  if (!imported.ok) {
    // The schema's own objection rides along: a hand-edited artifact is the one failure here
    // the reader can fix, and "not a valid review" alone does not tell them where to look.
    return { ok: false, failure: { code: "invalidContent", reason: imported.reason } };
  }
  // Symlinks resolved last, once the file is known to be readable: a symlinked artifact is a
  // real way to keep a review around (`recent.ts` stats through them for the same reason),
  // and a link opened alongside its target must be one tab sharing one progress record, not
  // two.
  return { ok: true, review: imported.review, path: await reviewIdentity(path) };
}

/** The path a review is known by: absolute, with symlinks followed — in the file's own name and
 * in every directory above it, `RVW_HOME` a link among them. A realpath that fails (the artifact
 * gone, a directory unreadable) leaves the absolute path standing; worst case a link and its
 * target are two reviews, which is what no resolving at all would make of them.
 *
 * The one spelling of a review's identity, so that nothing keys a review by a path the writer of
 * the key did not use: the guard answers it as the path a session is deduped by and keeps as
 * `reviewPath`, and the progress store (`progress.ts`) runs every path it is handed through it
 * before it names the record. The listing (`recent.ts`) names an artifact as it found it in the
 * reviews directory, through any link there, and once the store looked records up by that path
 * as given: under a linked `RVW_HOME` the start screen's rings and draft counts and the history's
 * marks and posting record were all read from a record nobody wrote. */
export function reviewIdentity(path: string): Promise<string> {
  const absolute = resolve(path);
  return realpath(absolute).catch(() => absolute);
}

/** What a launch asked the app to open: the artifact, and the local checkout to read it against
 * when the launcher named one (`rvw open --repo`). Both absolute; `repo` is still only a
 * candidate — the open path validates it exactly like the path an artifact names. */
export type ReviewOpenRequest = { path: string; repo: string | null };

/** The CLI / `open-file` argv → request step, pure so the resolution rule is tested
 * without a process. Scans from the end for the artifact (the trailing arg on both
 * the packaged `Reviewer x.reviewer.json` and the dev `electron . x.reviewer.json`
 * forms) and resolves a relative arg against the launch cwd (`second-instance`
 * carries `workingDirectory`; a first launch passes `process.cwd()`).
 *
 * The checkout is read from `--repo=<path>` anywhere in argv — the one token `rvw open` writes,
 * wherever Chromium left it (see `REVIEW_REPO_SWITCH`) — or from a `--repo <path>` pair a person
 * typed, whose value is never taken to be a switch or the artifact itself. The last one wins,
 * resolved against the same cwd. Returns null when no arg names a review — the focus-only
 * fallback, where a `--repo` has nothing to apply to. */
export function reviewOpenFromArgv(
  argv: readonly string[],
  workingDirectory: string,
): ReviewOpenRequest | null {
  let artifact: string | undefined;
  for (let index = argv.length - 1; index >= 0 && artifact === undefined; index--) {
    const arg = argv[index];
    if (arg !== undefined && arg.endsWith(REVIEW_EXTENSION)) {
      artifact = arg;
    }
  }
  if (artifact === undefined) {
    return null;
  }

  const joined = `${REVIEW_REPO_SWITCH}=`;
  let repo: string | null = null;
  for (const [index, arg] of argv.entries()) {
    if (arg.startsWith(joined) && arg.length > joined.length) {
      repo = resolve(workingDirectory, arg.slice(joined.length));
    } else if (arg === REVIEW_REPO_SWITCH) {
      const next = argv[index + 1];
      if (next !== undefined && !next.startsWith("-") && !next.endsWith(REVIEW_EXTENSION)) {
        repo = resolve(workingDirectory, next);
      }
    }
  }
  return { path: resolve(workingDirectory, artifact), repo };
}
