import { randomUUID } from "node:crypto";
import { mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { pullRequestLabel, samePullRequest, type PullRequest } from "../../shared/pull-request";
import type { PullRequestHistoryResponse } from "../../shared/pull-request-ipc";
import type { ConversationRead } from "../../shared/history-conversation";
import type { EarlierReview, EarlierReviews, PostingRecordRead } from "../../shared/history-text";
import { composeHistory } from "../../shared/pull-request-history";
import { loadReview } from "../../shared/node/review-store/read";
import type { RecentReview, RecentReviewsResponse } from "../../shared/review-ipc";
import type { Session } from "../../shared/session";
import type { ProgressStore } from "../review/progress";
import { createKeyedQueue } from "./queue";
import { isInside, worktreeLocation } from "./worktrees";

export type HistoryDeps = {
  historyRoot: () => Promise<string>;
  listReviews: () => Promise<RecentReviewsResponse>;
  progress: Pick<ProgressStore, "read" | "readPosted">;
  openReviews: () => readonly Session[];
  conversation: (pr: PullRequest) => Promise<ConversationRead>;
  now: () => Date;
};

export function historyLocation(root: string, pr: PullRequest): string {
  return `${worktreeLocation(root, pr)}.md`;
}

function isLevelsInside(root: string, directory: string, levels: number): boolean {
  return isInside(root, directory) && relative(root, directory).split(sep).length === levels;
}

function isOf(pr: PullRequest, review: RecentReview): boolean {
  const named = review.summary?.pr ?? null;
  return named !== null && samePullRequest(named, pr);
}

export async function earlierReview(
  deps: Pick<HistoryDeps, "progress" | "openReviews">,
  review: RecentReview,
): Promise<EarlierReview | null> {
  const loaded = await loadReview(review.path, "tolerant");
  if (!loaded.ok) {
    return null;
  }
  const artifact = loaded.artifact;
  const identity = loaded.realPath;
  const open = deps.openReviews().find((session) => session.reviewPath === identity);
  const [discards, posted] = await Promise.all([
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
    discards,
    posting: postingRead(posted),
  };
}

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

export async function writeInside(
  root: string,
  path: string,
  text: string,
  levels = 1,
): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  if (!isLevelsInside(root, await realpath(directory), levels)) {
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
