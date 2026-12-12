import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { pullRequestLabel, samePullRequest, type PullRequest } from "../../shared/pull-request";
import type { PullRequestHistoryResponse } from "../../shared/pull-request-ipc";
import {
  composeHistory,
  type ConversationRead,
  type EarlierReview,
  type EarlierReviews,
  type PostingRecordRead,
} from "../../shared/pull-request-history";
import { parseArtifactTolerantly } from "../../shared/review";
import type { RecentReview, RecentReviewsResponse } from "../../shared/review-ipc";
import type { Session } from "../../shared/session";
import { REVIEW_MAX_BYTES, reviewIdentity } from "../review/guard";
import type { ProgressStore } from "../review/progress";
import { createKeyedQueue } from "./queue";
import { isInside, worktreeLocation } from "./worktrees";

// The history of a pull request, written to a file an agent reads before it reviews the pull
// request again (`shared/pull-request-history.ts` composes the text and says what is in it). This
// is the effectful half: find the earlier reviews, read what the reader did with each, ask GitHub
// for the conversation, and write the file. Electron-free, its sources handed in (`HistoryDeps`),
// so it runs under plain node against temp directories.
//
// **`<userData>/history/<owner>/<repo>-<n>.md`**, lowercased, through the worktree layout's own
// function (`worktrees.ts`'s `worktreeLocation`, then `.md`), so a pull request's history and its
// worktree are named by one rule, and a name GitHub allows but a path does not want never reaches
// one. Never anywhere else:
//
// - **Not in the worktree.** An untracked file there is the reader's work to the flow
//   (`worktreeChanges` answers `uncommitted`), which blocks Fetch new commits — the step before a
//   re-review.
// - **Not in `~/.rvw`.** That directory is the CLI's, and `rvw emit` owns every byte of
//   `~/.rvw/reviews`: the app writing beside it would make two programs owners of one folder (the
//   reason progress and the worktrees are in userData).
// - **Not in the reader's checkout**, which is theirs.
//
// The path is proven inside the history directory before a byte is written: the join is checked by
// `worktreeLocation`, and the owner's directory is checked again once made, with its symlinks
// resolved, so a link planted there cannot carry the write elsewhere. The write is a temp file made
// with `wx` (it refuses a name that exists, a link included) and a rename over the last history,
// so a crash leaves the old file or the new one, never half of either.
//
// **Written every time it is asked for**, even when it can only say there is no earlier review and
// no conversation: a prompt that names the file must never point at nothing. Two asks for one pull
// request are queued, so they cannot interleave; asks for different pull requests run side by side.
//
// **The reader's own text.** Edits to a comment — a refined text for the author, a rewritten
// finding — live only on the open review (`shared/session.ts`): closing the tab keeps the marks
// (the progress record) and drops the text. So for a review that is open in a tab the file quotes
// what the reader left there, its marks included, and says so; for any other, the artifact's text
// and the progress record's marks. The posting record is always the progress record's: main is its
// only writer.

export type HistoryDeps = {
  /** The history directory, made and resolved (the way `PullRequestDeps.worktreesRoot` is). */
  historyRoot: () => Promise<string>;
  /** rvw's reviews, listed as the start screen lists them (`review/recent.ts`). */
  listReviews: () => Promise<RecentReviewsResponse>;
  progress: Pick<ProgressStore, "read" | "readPosted">;
  /** The sessions main holds: an open review's text is the reader's. */
  openReviews: () => readonly Session[];
  /** The pull request's conversation on GitHub, or why it could not be asked for. */
  conversation: (pr: PullRequest) => Promise<ConversationRead>;
  now: () => Date;
};

/** The history file of a pull request under `root`: the worktree layout's directory, as a file.
 * Throws, as `worktreeLocation` does, if the join would leave `root`. */
export function historyLocation(root: string, pr: PullRequest): string {
  return `${worktreeLocation(root, pr)}.md`;
}

/** Whether `directory` (resolved) is exactly one level inside `root` (resolved): the owner's
 * directory, and not a link to anywhere else. */
function isOwnerDirectory(root: string, directory: string): boolean {
  return isInside(root, directory) && relative(root, directory).split(sep).length === 1;
}

/** Whether `review` is one of `pr`'s: the agent's `pr`, else its worktree's — the summary carries
 * the open path's precedence (`review/recent.ts`'s `summarizeArtifact`). */
function isOf(pr: PullRequest, review: RecentReview): boolean {
  const named = review.summary?.pr ?? null;
  return named !== null && samePullRequest(named, pr);
}

/** One earlier review, read whole, or null when its file is no longer one (gone, over the cap,
 * not an artifact) — it is left out, like an unreadable row in the list. */
async function earlierReview(
  deps: HistoryDeps,
  review: RecentReview,
): Promise<EarlierReview | null> {
  let bytes: string;
  try {
    // The size check before the read, as the guard and the listing do it.
    if ((await stat(review.path)).size > REVIEW_MAX_BYTES) {
      return null;
    }
    bytes = await readFile(review.path, "utf8");
  } catch {
    return null;
  }
  // The open path's read, so an earlier review another build of rvw wrote is in the history as
  // it is in the list, with what this build cannot read of it left out.
  const parsed = parseArtifactTolerantly(bytes);
  if (!parsed.ok) {
    return null;
  }
  const artifact = parsed.artifact;
  // A session keeps the review's identity (`Session.reviewPath`, the guard's); the listing names
  // it under the reviews directory as found, through any link. The progress store resolves what
  // it is handed the same way, so the marks and the posting record below are found either way.
  const identity = await reviewIdentity(review.path);
  const open = deps.openReviews().find((session) => session.reviewPath === identity);
  const [marks, posted] = await Promise.all([
    open === undefined
      ? deps.progress.read(review.path).then((progress) => progress.resolvedComments)
      : Promise.resolve(open.resolvedComments),
    deps.progress.readPosted(review.path),
  ]);
  return {
    path: review.path,
    writtenAt: review.modified,
    artifact,
    textFrom: open === undefined ? "artifact" : "openReview",
    comments: open === undefined ? artifact.comments : open.comments,
    overview: open === undefined ? (artifact.overview ?? null) : open.overview,
    marks,
    posting: postingRead(posted),
  };
}

/** The progress store's answer about what was posted, as the history reads it. */
function postingRead(posted: Awaited<ReturnType<ProgressStore["readPosted"]>>): PostingRecordRead {
  if (!posted.ok) {
    return { kind: "unreadable" };
  }
  return posted.record === null ? { kind: "none" } : { kind: "record", record: posted.record };
}

async function earlierReviews(deps: HistoryDeps, pr: PullRequest): Promise<EarlierReviews> {
  const listed = await deps.listReviews();
  if (listed.unreadable) {
    return { kind: "unreadable" };
  }
  const reviews = await Promise.all(
    listed.reviews
      .filter((review) => isOf(pr, review))
      .map((review) => earlierReview(deps, review)),
  );
  return { kind: "read", reviews: reviews.flatMap((review) => review ?? []) };
}

/** Write `text` at `path` under `root`, proven inside it first: temp file, then rename. */
async function writeInside(root: string, path: string, text: string): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  if (!isOwnerDirectory(root, await realpath(directory))) {
    throw new Error(`Refusing a history path outside ${root}: ${path}`);
  }
  const temp = join(directory, `.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, text, { encoding: "utf8", flag: "wx" });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** Compose and write one pull request's history. */
export async function writePullRequestHistory(
  deps: HistoryDeps,
  pr: PullRequest,
): Promise<PullRequestHistoryResponse> {
  const [earlier, conversation] = await Promise.all([
    earlierReviews(deps, pr),
    deps.conversation(pr),
  ]);
  const text = composeHistory({
    pullRequest: pr,
    earlier,
    conversation,
    now: deps.now().toISOString(),
  });
  try {
    const root = await deps.historyRoot();
    const path = historyLocation(root, pr);
    await writeInside(root, path, text);
    return { ok: true, path, conversation: conversation.kind };
  } catch (error) {
    console.error("A pull request's history could not be written:", error);
    return { ok: false, failure: { code: "writeFailed" } };
  }
}

export type HistoryWriter = (pr: PullRequest) => Promise<PullRequestHistoryResponse>;

/** `writePullRequestHistory`, one at a time per pull request, and an unexpected throw answered as
 * a typed failure so no rejected promise crosses the bridge. */
export function createHistoryWriter(deps: HistoryDeps): HistoryWriter {
  const exclusive = createKeyedQueue();
  return (pr) =>
    exclusive([`history:${pullRequestLabel(pr).toLowerCase()}`], async () => {
      try {
        return await writePullRequestHistory(deps, pr);
      } catch (error) {
        console.error("A pull request's history failed unexpectedly:", error);
        return { ok: false, failure: { code: "unexpected" } } as const;
      }
    });
}
