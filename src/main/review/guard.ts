import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { loadReview, type ReviewLoadFailure } from "../../shared/node/review-store/read";
import { REVIEW_REPO_SWITCH } from "../../shared/node/reviews-dir";
import {
  firstIssueReason,
  importArtifact,
  type ImportedReview,
  type ReviewStamp,
} from "../../shared/review";
import { describeReviewFileProblem } from "../../shared/review-files/problems";
import type { ReviewOpenFailure } from "../../shared/review-ipc";
import { reviewKindOf } from "../../shared/review-kind";

// The one seam every open path funnels through: a path — from a renderer drop, a dialog pick,
// argv, `open-file`, a Recent Reviews row or Locate's retry — is untrusted until every check here
// has passed. Electron-free on purpose: each entry delivers a string; this turns a string into an
// `ImportedReview` or a typed failure, never a throw.
//
// A review is a `.reviewer` folder, its `.reviewer.zip`, or a legacy `.reviewer.json`, told apart
// by name (`shared/review-kind.ts`). The reading is the shared shell's (`loadReview`, tolerant, the
// one the CLI reads with strictly): it checks the name before touching the disk, the disk against
// the name, and every cap and refusal in `shared/node/review-store/limits.ts` before the core
// sees a byte; a `.reviewer.json` is read by the JSON read alone, as it always was. What is left
// here is the mapping of its refusals onto the codes the renderer has sentences for, and the
// stamping every kind shares (`importArtifact`).
//
// The read runs on main's event loop, and is kept there knowingly. The largest zip the caps admit
// (10,000 entries, about 32 MiB inflated) held main for 1.2 to 1.9 s in the built app, six opens
// over two runs of app-drive's `review-zip-time`: a settings request sent 50 ms into the open
// waited as long. The window stays drawn and scrollable (the renderer is its own process); menus
// and every other IPC answer wait. A review an agent writes is a few dozen files, so a worker for
// the cap's edge would buy little; if that edge becomes common, the read moves to a
// `worker_threads` worker here, and nothing above this seam changes.

export type ReviewImportResult =
  /** `path` is the artifact as the shell resolved it — absolute, and with symlinks followed in
   * the review's own name and every directory above it. Returned rather than left to the caller
   * to re-derive, because it is the key the session is deduped by and the key its progress is
   * stored under: two callers canonicalizing a path two ways would quietly become two tabs over
   * one review. A symlinked review is a real way to keep one around (`recent.ts` lists through
   * links for the same reason), and a link opened alongside its target is one tab sharing one
   * progress record. */
  { ok: true; review: ImportedReview; path: string } | { ok: false; failure: ReviewOpenFailure };

export async function importReviewFromPath(
  rawPath: string,
  stamp: ReviewStamp,
): Promise<ReviewImportResult> {
  const loaded = await loadReview(rawPath, "tolerant");
  if (!loaded.ok) {
    return { ok: false, failure: openFailureOf(loaded, rawPath) };
  }
  const review = importArtifact(
    loaded.artifact,
    { leftOut: loaded.leftOut, digest: loaded.kind === "json" ? null : loaded.digest },
    stamp,
  );
  return { ok: true, review, path: loaded.realPath };
}

/** The shell's refusal as the renderer's failure. A value-returning switch with no default, so a
 * refusal the shell grows is a compile error here until it has a code the banner can say. The
 * entry-level refusals keep the entry's name, already made showable by the shell; the zip's shape
 * reasons fold to "not a zip this reads", because a reader can do nothing different about a
 * zip64 than about a truncated one. */
function openFailureOf(failure: ReviewLoadFailure, rawPath: string): ReviewOpenFailure {
  switch (failure.code) {
    case "wrongExtension":
      return { code: "wrongExtension" };
    case "notFound":
      return { code: "fileNotFound" };
    case "unreadable":
      return { code: "unreadable" };
    case "wrongType":
      return {
        code: "wrongType",
        expected: reviewKindOf(rawPath) === "folder" ? "folder" : "file",
      };
    case "tooLarge":
      return { code: "tooLarge" };
    case "tooManyEntries":
      return { code: "tooManyEntries" };
    case "tooDeep":
      return { code: "refusedEntry", name: failure.name, reason: "tooDeep" };
    case "symlinkInside":
      return { code: "refusedEntry", name: failure.name, reason: "link" };
    case "specialFile":
      return { code: "refusedEntry", name: failure.name, reason: "special" };
    case "changedWhileReading":
      return { code: "refusedEntry", name: failure.name, reason: "changed" };
    case "badEntryName":
      return { code: "refusedEntry", name: failure.name, reason: "badName" };
    case "duplicateEntry":
      return { code: "refusedEntry", name: failure.name, reason: "duplicate" };
    case "encryptedEntry":
      return { code: "refusedEntry", name: failure.name, reason: "encrypted" };
    case "unsupportedMethod":
      return { code: "refusedEntry", name: failure.name, reason: "unsupportedMethod" };
    case "corruptEntry":
      return { code: "refusedEntry", name: failure.name, reason: "corrupt" };
    case "notAZip":
      return { code: "notAZip", reason: "unreadable" };
    case "manyTopFolders":
      return { code: "notAZip", reason: "manyFolders" };
    case "invalidArtifact":
      return { code: "invalidContent", reason: firstIssueReason(failure.issues) };
    case "invalidFiles":
      return { code: "invalidContent", reason: firstProblemReason(failure) };
  }
}

/** The first problem the folder grammar found, located in the review's own files as the CLI
 * prints it (`file:line:column`, then the sentence). Only the first, for `firstIssueReason`'s
 * reason: the banner is one line, and `rvw check` prints the list. The file name is the shell's
 * shown text and every quoted value in the sentence is bounded, so the line is bounded too. */
function firstProblemReason(failure: Extract<ReviewLoadFailure, { code: "invalidFiles" }>): string {
  const problem = failure.problems[0];
  if (problem === undefined) {
    // Unreachable: the core refuses with at least one problem. Answered rather than asserted —
    // an open must not throw on the way to a banner.
    return "The folder is not a valid review.";
  }
  return `${problem.file}:${problem.line}:${problem.column} ${describeReviewFileProblem(problem)}`;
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
 * without a process. Scans from the end for the review (the trailing arg on both
 * the packaged `Reviewer x.reviewer` and the dev `electron . x.reviewer` forms): an arg whose
 * name says a review kind (`reviewKindOf`, which ignores the slash a shell's tab completion leaves
 * on a folder), never a switch. Resolves a relative arg against the launch cwd (`second-instance`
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
    if (arg !== undefined && namesReview(arg)) {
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
      if (next !== undefined && !next.startsWith("-") && !namesReview(next)) {
        repo = resolve(workingDirectory, next);
      }
    }
  }
  return { path: resolve(workingDirectory, artifact), repo };
}

/** Whether an argv entry names a review rather than a switch: Chromium's own switches
 * (`--user-data-dir=…`) can end in anything. */
function namesReview(arg: string): boolean {
  return !arg.startsWith("-") && reviewKindOf(arg) !== null;
}
