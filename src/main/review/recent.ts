import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PullRequest } from "../../shared/pull-request";
import { repoDisplayName, type ReviewArtifact, type ReviewLayerInput } from "../../shared/review";
import { folderStamp } from "../../shared/node/review-store/folder";
import { loadReview } from "../../shared/node/review-store/read";
import { reviewsDir } from "../../shared/node/reviews-dir";
import { errnoCode } from "../../shared/errors";
import { reviewKindOf, type ReviewKind } from "../../shared/review-kind";
import type {
  RecentReview,
  RecentReviewSummary,
  RecentReviewsResponse,
} from "../../shared/review-ipc";
import { hasProgress, type ReviewProgressSummary } from "../../shared/review-progress";
import { pullRequestOfWorktree, realPath } from "../pull-request/worktrees";
import type { ProgressListing, ProgressStore } from "./progress";

// Reading rvw's managed reviews directory, for the picker that lists what has been reviewed
// before. The directory is the CLI's output and this is the app's only look inside it —
// `reviewsDir` is imported from shared rather than restated, so the two programs cannot drift
// to different folders and leave the list permanently empty.
//
// Nothing here opens a review. It stats, sorts, and reads — the actual open still goes through
// `guard.ts` on the path the reader picks, so this module can be wrong about a file (stale
// mtime, a summary read a moment before someone rewrote it) without any of that reaching a
// session.
//
// Every kind is listed: a `.reviewer` folder, a `.reviewer.zip`, a `.reviewer.json`. Each row is
// read whole, through the one reading the open uses (`loadReview`, tolerant, under the same caps),
// so a row shown as readable is a review that opens, and one the open would refuse is listed as
// unreadable rather than hidden. Not a two-file peek at `review.json` and `review.md`: a peek that
// passed a folder whose findings the open then refuses would break that promise.
//
// Two orderings matter and they are not the same one. The *sort* is over every review in the
// directory, so "newest first" means newest of all of them; the *cap* is applied after, so a
// directory with a thousand reviews still shows the newest ones and drops the oldest. Doing it the
// other way — cap then sort — would show an arbitrary N sorted nicely.
//
// A folder's time is the newest mtime of anything in it (the reading shell's `modifiedMs`): the
// folder's own mtime moves only when an entry is added, removed or renamed in it, not when
// `review.md` or a finding is edited in place. Only a read can know it, and reading every review
// before the cap would read a thousand to show two hundred. So the cap is taken over a cheap stat
// (a file's mtime, a folder's own mtime), the rows kept are read, and they are sorted again by
// what the read found. A folder's own mtime is never later than its newest entry's, so the one
// thing this can get wrong is a folder edited in place and otherwise older than the two hundredth
// row, left out of a list that is already truncated.
//
// What a read found is kept in main (`RecentReads`) and a path is read again only once its stamp
// moves: the real path, and a file's size and mtime or a folder's `folderStamp`. The listing runs
// on every visit to the start screen, every focus and every queue change, and a zip is inflated and
// checked on main's loop — synchronously, about a second for a legal 10,000-entry one — so
// re-reading every row each time blocked the window on every refresh, and an unreadable row was
// paid for again each time for the same answer. So the refusal is kept too. A folder's stamp is
// still a walk (`lstat` of every entry, no file opened): asynchronous, off main's loop, and it is
// the only way to see an edit inside one, which the folder's own mtime does not show.

/** How many reviews the list will carry. High enough that no real reviews directory reaches
 * it (this is a folder one CLI writes one review to per run), low enough that the read pass
 * below stays short. Whatever is dropped is counted and reported, never
 * silently swallowed. */
export const RECENT_MAX = 200;

/** The layer tree flattened to a count — a walk, because `layers` nests and a reader
 * comparing two rows means "how many sections does it have", not "how many top-level ones". */
function countLayers(layers: readonly ReviewLayerInput[]): number {
  return layers.reduce((total, layer) => total + 1 + countLayers(layer.children), 0);
}

/** What the app knows about an artifact that the artifact cannot say: where Review Pull
 * Request…'s worktrees are (resolved, or null while there is no such directory), and how many of
 * its comments are drafts pending on GitHub. */
export type LocalFacts = { worktreesRoot: string | null; pending: number };

/** What the listing reads beside the directory: the progress records, the worktrees directory as
 * configured (unresolved), and what earlier listings read (`RecentReads`). */
export type RecentSources = {
  progress: ProgressStore;
  worktreesDir: string;
  recentReads: RecentReads;
};

/** What a row reads off the artifact alone: its summary less what the app knows locally, `pr` being
 * the artifact's own. A few names and counts, so it is what `RecentReads` keeps rather than the
 * artifact, whose patch can run to megabytes. */
type ArtifactFacts = Omit<RecentReviewSummary, "pending">;

/** A review's artifact, as the open reads it (`loadReview`, tolerant) → the handful of facts a
 * row shows. Pure. A file another build of rvw wrote is a row like any other, and what the open
 * left out of it is said once it is open (on its overview, else on the rail), not here. */
export function summarizeArtifact(
  artifact: ReviewArtifact,
  local: LocalFacts,
): RecentReviewSummary {
  return withLocalFacts(artifactFacts(artifact), local);
}

function withLocalFacts(facts: ArtifactFacts, local: LocalFacts): RecentReviewSummary {
  // The open path's precedence (`reviewOriginFor`): the agent's `pr`, else the worktree's. The
  // path is compared as `rvw emit` recorded it, which is git's toplevel and so already real.
  const worktreePr: PullRequest | null =
    local.worktreesRoot === null
      ? null
      : pullRequestOfWorktree(local.worktreesRoot, facts.repoPath);
  return { ...facts, pr: facts.pr ?? worktreePr, pending: local.pending };
}

function artifactFacts(artifact: ReviewArtifact): ArtifactFacts {
  return {
    repoPath: artifact.repo,
    // Derived from the path by the same function `importReview` derives it with — the row
    // and the tab it opens should not disagree about what the repo is called.
    repoName: repoDisplayName(artifact.repo),
    base: artifact.base,
    head: artifact.head,
    title: artifact.overview?.title ?? null,
    // The same read as the title, one key over: the row shows the author's claim about the
    // change beside the name of it, and neither is derived from anything.
    verdict: artifact.overview?.verdict ?? null,
    comments: artifact.comments.length,
    blocking: artifact.comments.filter((comment) => comment.severity === "blocking").length,
    layers: countLayers(artifact.layers),
    portable: artifact.patch !== undefined && artifact.patch.length > 0,
    pr: artifact.pr ?? null,
    reviewedHead: artifact.reviewedHead ?? null,
  };
}

/** One candidate, after the cheap pass: its path and kind, the mtime the cap is taken over, and
 * its size (a file's; a folder's own, which says nothing about what it holds). */
type Candidate = { path: string; kind: ReviewKind; modified: number; size: number };

/** Every entry of `dir` whose name says a review kind and whose type agrees (a `.reviewer` that
 * is a directory, a `.reviewer.zip` or `.reviewer.json` that is a file), with its own mtime. One
 * that vanishes between the listing and the stat is dropped rather than reported — it is a race
 * with the CLI, not a state worth showing anyone. A name whose type disagrees (a directory called
 * `x.reviewer.json`) is no review and is left out like any other stray. */
async function candidates(dir: string, names: readonly string[]): Promise<Candidate[]> {
  const stated = await Promise.all(
    names.map(async (name): Promise<Candidate | null> => {
      const kind = reviewKindOf(name);
      if (kind === null) {
        return null;
      }
      const path = join(dir, name);
      try {
        // `stat`, not the readdir entry's own type: a symlinked review is a real way to keep one
        // around, and a dirent reports the link rather than its target.
        const stats = await stat(path);
        const agrees = kind === "folder" ? stats.isDirectory() : stats.isFile();
        return agrees ? { path, kind, modified: stats.mtimeMs, size: stats.size } : null;
      } catch {
        return null;
      }
    }),
  );
  return stated.filter((candidate): candidate is Candidate => candidate !== null);
}

/** A candidate read whole: its summary, or null when the open would refuse it, and the time it
 * sorts by (for a folder, its newest entry's). Why one failed is dropped here on purpose — a row
 * has no room for it, and the click that follows lands in the open path, which does say. */
type ReadCandidate = { path: string; modified: number; summary: RecentReviewSummary | null };

/** What one listed path held when it was last read: the stamp it was read under, and the read
 * (its facts, or null for a refusal), in flight or done. Kept in flight so two refreshes that
 * overlap — a focus and a queue change — read a slow zip once between them. */
type KeptRead = { stamp: string; read: Promise<{ modified: number; facts: ArtifactFacts | null }> };

/** What the listing has read, by the path it listed. Main's one instance lives as long as the app;
 * each listing drops the paths it no longer shows, so it never holds more than `RECENT_MAX`. */
export type RecentReads = Map<string, KeptRead>;

export function createRecentReads(): RecentReads {
  return new Map();
}

/** The stamp a candidate's read is kept under, or null when the open would refuse it outright: a
 * path whose real path cannot be had, or a folder the walk refuses (the same walk, under the same
 * caps, that the read begins with). A file is its real path, size and mtime; a folder its real path
 * and `folderStamp`. Real path included because the listed name may be a link, re-pointed since. */
async function stampOf(candidate: Candidate): Promise<string | null> {
  let real: string;
  try {
    real = await realpath(candidate.path);
  } catch {
    return null;
  }
  if (candidate.kind !== "folder") {
    // NUL-separated: the one byte no path can hold, so no two stamps run together.
    return `${real}\0${candidate.size}\0${candidate.modified}`;
  }
  const walked = await folderStamp(real);
  return walked.ok
    ? `${real}\0${walked.stamp.modifiedMs}\0${walked.stamp.entries}\0${walked.stamp.bytes}`
    : null;
}

async function readFacts(
  candidate: Candidate,
): Promise<{ modified: number; facts: ArtifactFacts | null }> {
  const loaded = await loadReview(candidate.path, "tolerant");
  return loaded.ok
    ? { modified: loaded.modifiedMs, facts: artifactFacts(loaded.artifact) }
    : { modified: candidate.modified, facts: null };
}

async function readCandidate(
  candidate: Candidate,
  reads: RecentReads,
  local: LocalFacts,
): Promise<ReadCandidate> {
  // Stamped *before* the read: a change landing between the two is then kept under the old stamp
  // and read again next time. Stamped after, an old read would be kept under the new stamp and
  // shown until the review next changed.
  const stamp = await stampOf(candidate);
  if (stamp === null) {
    reads.delete(candidate.path);
    return { path: candidate.path, modified: candidate.modified, summary: null };
  }
  let kept = reads.get(candidate.path);
  if (kept?.stamp !== stamp) {
    kept = { stamp, read: readFacts(candidate) };
    reads.set(candidate.path, kept);
  }
  const { modified, facts } = await kept.read;
  return {
    path: candidate.path,
    modified,
    summary: facts === null ? null : withLocalFacts(facts, local),
  };
}

/** Newest first. Ties (two emits inside one filesystem tick) fall back to the path, so the order
 * is at least stable across two calls rather than however the sort happened to land. */
type Dated = { path: string; modified: number };

function newestFirst(left: Dated, right: Dated): number {
  return right.modified - left.modified || left.path.localeCompare(right.path);
}

/** The reviews directory as a list: newest first, capped, each row carrying what its review
 * says about itself. `env`/`home` are arguments so a test can point the whole thing at a temp
 * directory without touching the real one — the same injection `reviewsDir` already asks for.
 *
 * A missing directory is not a failure: it is what a machine that has never run `rvw emit`
 * looks like, and it answers with an empty list. Only a directory that exists and refuses to be
 * listed sets `unreadable`. */
export async function listRecentReviews(
  { progress, worktreesDir, recentReads }: RecentSources,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Promise<RecentReviewsResponse> {
  const dir = reviewsDir(env, home);

  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    const missing = errnoCode(error) === "ENOENT";
    return { dir, reviews: [], truncated: 0, unreadable: !missing };
  }

  const found = await candidates(dir, names);
  found.sort(newestFirst);

  const kept = found.slice(0, RECENT_MAX);
  const shown = new Set(kept.map((candidate) => candidate.path));
  for (const path of recentReads.keys()) {
    if (!shown.has(path)) {
      recentReads.delete(path);
    }
  }
  // Progress rides alongside the summaries rather than being fetched per row by the renderer:
  // this pass already opens every artifact, and one more small read per candidate — all of
  // them in flight together, like the summaries — is far cheaper than a round trip per row.
  //
  // The pending-draft count lives in the same record, which is why the records are read before
  // the artifacts rather than beside them: a summary carries it.
  //
  // The paths are as found here, through whatever link the reviews directory is reached by; the
  // store names each record by the review's real path (`progress.ts`), the one the guard opened
  // it by and the marks were written under, so a linked `RVW_HOME` still finds them.
  const [listings, worktreesRoot] = await Promise.all([
    progress.summaries(kept.map((candidate) => candidate.path)),
    realPath(worktreesDir),
  ]);
  const read = await Promise.all(
    kept.map((candidate) =>
      readCandidate(candidate, recentReads, {
        worktreesRoot,
        pending: listings.get(candidate.path)?.pendingDrafts ?? 0,
      }),
    ),
  );
  read.sort(newestFirst);
  const reviews = read.map(
    (candidate): RecentReview => ({
      path: candidate.path,
      modified: new Date(candidate.modified).toISOString(),
      summary: candidate.summary,
      // Only a *started* review carries one. A row for something nobody has opened should
      // show no glyph at all, and null says that once here rather than at each of the two
      // surfaces that render a row.
      progress: tallyFor(listings, candidate.path),
    }),
  );

  // The one place the whole artifact directory is known, so the one place the sweep is cheap
  // enough to run: every record named here is live without the store having to stat anything.
  // It is a fast path and not the question — the store asks each remaining record where its
  // own artifact is, because a review opened by path lives outside this directory and is not
  // an orphan. Deliberately over the *found* set, not the capped one — a review pushed past
  // RECENT_MAX is still on disk, and sweeping its progress because the list was long would be
  // a silent data loss. Fire-and-forget: the list must not wait on housekeeping.
  void progress.prune(found.map((candidate) => candidate.path)).catch(() => {});

  return { dir, reviews, truncated: found.length - kept.length, unreadable: false };
}

/** A candidate's tally, or null when there is nothing to show — no record, or one whose
 * reader never marked a file. Both mean "not started", which is a row with no ring. */
function tallyFor(
  listings: ReadonlyMap<string, ProgressListing>,
  path: string,
): ReviewProgressSummary | null {
  const tally = listings.get(path)?.tally;
  return tally !== undefined && hasProgress(tally) ? tally : null;
}
