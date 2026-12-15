import { commentFingerprint } from "../../shared/fingerprint";
import type {
  GitHubDeletePendingRequest,
  GitHubDeletePendingResponse,
  GitHubPostedResponse,
  GitHubPostRecord,
} from "../../shared/github-posting";
import type { PullRequest } from "../../shared/pull-request";
import { deletePendingComment } from "./graphql";
import { commentState, postedReviews, type PostedReview } from "./pending-read";
import { openForWrite, recordWithCopies, type PosterContext } from "./posting-context";
import { fail, postedStateOf, reviewOf } from "./posting-record";

export const NOTHING_POSTED: GitHubPostedResponse = {
  ok: true,
  value: { comments: {}, unverified: null },
};

function pendingReviewIds(record: GitHubPostRecord): string[] {
  return [
    ...new Set(
      Object.values(record.comments).flatMap((entry) =>
        entry.state === "pending" ? [entry.reviewId] : [],
      ),
    ),
  ];
}

function followGitHub(record: GitHubPostRecord, reviews: ReadonlyMap<string, PostedReview>): void {
  for (const [fingerprint, entry] of Object.entries(record.comments)) {
    const review = entry.state === "pending" ? reviews.get(entry.reviewId) : undefined;
    switch (review?.kind) {
      case undefined:
        break;
      case "gone":
        delete record.comments[fingerprint];
        break;
      case "submitted":
        record.comments[fingerprint] = { ...entry, state: "submitted" };
        break;
      case "pending":
        if (review.complete && !review.commentIds.has(entry.commentId)) {
          delete record.comments[fingerprint];
        }
        break;
    }
  }
}

export async function readPosted(
  context: PosterContext,
  sessionId: string,
  pr: PullRequest,
): Promise<GitHubPostedResponse> {
  const { deps } = context;
  const again = reviewOf(deps.findSession(sessionId));
  if (!again.ok) {
    return NOTHING_POSTED;
  }
  const { session, reviewedHead, artifactPath } = again.review;
  const stored = await deps.records.read(artifactPath);
  if (!stored.ok) {
    return { ok: true, value: { comments: {}, unverified: { code: "recordUnreadable" } } };
  }
  const record = await recordWithCopies(context, { pr, reviewedHead, artifactPath }, stored.record);
  const reviewIds = pendingReviewIds(record);
  if (reviewIds.length === 0) {
    return { ok: true, value: postedStateOf(session.comments, record, null) };
  }
  const auth = await deps.authFor();
  if (auth === null) {
    return { ok: true, value: postedStateOf(session.comments, record, { code: "noToken" }) };
  }
  const reviews = await postedReviews(deps.client, auth, reviewIds, context.now());
  if (!reviews.ok) {
    return { ok: true, value: postedStateOf(session.comments, record, reviews.failure) };
  }
  const before = JSON.stringify(record);
  followGitHub(record, reviews.value);
  if (JSON.stringify(record) !== before) {
    await deps.records.write(artifactPath, record);
  }
  return { ok: true, value: postedStateOf(session.comments, record, null) };
}

export async function removeLocked(
  context: PosterContext,
  request: GitHubDeletePendingRequest,
  pr: PullRequest,
): Promise<GitHubDeletePendingResponse> {
  const { deps } = context;
  const again = openForWrite(context, request.sessionId);
  if (!again.ok) {
    return again;
  }
  const { session, reviewedHead, artifactPath } = again.review;
  const comment = session.comments.find((candidate) => candidate.id === request.commentId);
  const stored = await deps.records.read(artifactPath);
  if (!stored.ok) {
    return fail({ code: "recordUnreadable" });
  }
  const record = await recordWithCopies(context, { pr, reviewedHead, artifactPath }, stored.record);
  const fingerprint = comment === undefined ? null : commentFingerprint(comment);
  const entry = fingerprint === null ? undefined : record.comments[fingerprint];
  if (fingerprint === null || entry === undefined || entry.state !== "pending") {
    return fail({ code: "notPending" });
  }
  const auth = await deps.authFor();
  if (auth === null) {
    return fail({ code: "noToken" });
  }
  const state = await commentState(deps.client, auth, entry.commentId, context.now());
  if (!state.ok) {
    return fail(state.failure);
  }
  switch (state.value) {
    case "gone":
      break;
    case "notPendingMine":
      record.comments[fingerprint] = { ...entry, state: "submitted" };
      await deps.records.write(artifactPath, record);
      return fail({ code: "notPending" });
    case "pendingMine": {
      const deleted = await deletePendingComment(deps.client, auth, entry.commentId, context.now());
      if (!deleted.ok) {
        return fail(deleted.failure);
      }
      break;
    }
  }
  delete record.comments[fingerprint];
  await deps.records.write(artifactPath, record);
  return { ok: true, value: postedStateOf(session.comments, record, null) };
}
