import type {
  GitHubPostFailure,
  GitHubPostResult,
  GitHubSubmitRequest,
  GitHubSubmitResponse,
} from "../../shared/github-posting";
import { submissionNeedsContent } from "../../shared/github-posting";
import type { GitHubAuth } from "./client";
import { startPendingReview } from "./graphql";
import { findPendingReview, postedReviews, type PendingReview } from "./pending-read";
import {
  connect,
  currentRecord,
  onlyPendingAt,
  openForWrite,
  type PosterContext,
} from "./posting-context";
import { uncertain } from "./posting-plan";
import { postLocked } from "./posting-post";
import { fail, postedStateOf, type PostableReview, type Refused } from "./posting-record";

export type SubmitReady = { review: PostableReview; auth: GitHubAuth; post: GitHubPostResult };

export type SubmitStart =
  | { kind: "ready"; ready: SubmitReady }
  | { kind: "answered"; answer: GitHubSubmitResponse };

export type SubmitTarget = { ok: true; reviewId: string; first: PendingReview | null } | Refused;

export function notSubmitted(
  post: GitHubPostResult,
  failure: GitHubPostFailure,
): GitHubSubmitResponse {
  return { ok: true, value: { post, notSubmitted: failure } };
}

async function postFirst(
  context: PosterContext,
  request: GitHubSubmitRequest,
  ready: SubmitReady,
): Promise<SubmitStart> {
  const posted = await postLocked(context, {
    sessionId: request.sessionId,
    comments: request.comments,
    ...(request.acceptHead === undefined ? {} : { acceptHead: request.acceptHead }),
  });
  if (!posted.ok) {
    return { kind: "answered", answer: posted };
  }
  const post = posted.value;
  const unposted = request.comments.some(({ id }) => {
    const outcome = post.outcomes[id];
    return outcome?.kind !== "posted" && outcome?.kind !== "alreadyPending";
  });
  if (post.stoppedBy !== null || unposted) {
    return {
      kind: "answered",
      answer: notSubmitted(post, post.stoppedBy ?? { code: "notAllPosted" }),
    };
  }
  return { kind: "ready", ready: { ...ready, post } };
}

export async function prepareSubmission(
  context: PosterContext,
  request: GitHubSubmitRequest,
): Promise<SubmitStart> {
  const found = openForWrite(context, request.sessionId);
  if (!found.ok) {
    return { kind: "answered", answer: found };
  }
  const { review } = found;
  const connected = await connect(context, review, request.acceptHead);
  if (!connected.ok) {
    return { kind: "answered", answer: connected };
  }
  const { auth, info } = connected.value;
  const author = info.author?.toLowerCase() ?? null;
  if (request.submitAs !== "comment" && author === auth.login.toLowerCase()) {
    return { kind: "answered", answer: fail({ code: "ownPullRequest" }) };
  }
  const state = postedStateOf(review.session.comments, await currentRecord(context, review), null);
  const ready: SubmitReady = { review, auth, post: { outcomes: {}, state, stoppedBy: null } };
  return request.comments.length > 0
    ? postFirst(context, request, ready)
    : { kind: "ready", ready };
}

export async function submissionTarget(
  context: PosterContext,
  ready: SubmitReady,
  request: GitHubSubmitRequest,
): Promise<SubmitTarget> {
  const { review, auth } = ready;
  const lookup = await findPendingReview(context.deps.client, auth, review.pr, context.now());
  if (!lookup.ok) {
    return fail(lookup.failure);
  }
  const atHead = onlyPendingAt(lookup.value.mine, review.reviewedHead);
  if (!atHead.ok) {
    return atHead;
  }
  const first = atHead.pending;
  const hasComments = first !== null && first.comments.length > 0;
  if (submissionNeedsContent(request.submitAs) && !hasComments && request.summary.trim() === "") {
    return fail({ code: "nothingToSubmit" });
  }
  if (first !== null) {
    return { ok: true, reviewId: first.id, first };
  }
  const started = await startPendingReview(
    context.deps.client,
    auth,
    { pullRequestId: lookup.value.pullRequestId, reviewedHead: review.reviewedHead },
    context.now(),
  );
  return started.ok ? { ok: true, reviewId: started.value, first } : fail(started.failure);
}

export async function landedAnyway(
  context: PosterContext,
  auth: GitHubAuth,
  reviewId: string,
  failure: GitHubPostFailure,
): Promise<boolean> {
  if (!uncertain(failure)) {
    return false;
  }
  const after = await postedReviews(context.deps.client, auth, [reviewId], context.now());
  return after.ok && after.value.get(reviewId)?.kind === "submitted";
}

export async function recordSubmission(
  context: PosterContext,
  ready: SubmitReady,
  target: { reviewId: string; first: PendingReview | null },
): Promise<GitHubSubmitResponse> {
  const { review, post } = ready;
  const { reviewId, first } = target;
  const record = await currentRecord(context, review);
  const went = new Set(first?.comments.map((comment) => comment.id) ?? []);
  for (const [fingerprint, entry] of Object.entries(record.comments)) {
    if (entry.reviewId !== reviewId || entry.state !== "pending") {
      continue;
    }
    if (went.has(entry.commentId)) {
      record.comments[fingerprint] = { ...entry, state: "submitted" };
    } else if (first?.complete === true) {
      delete record.comments[fingerprint];
    }
  }
  if ((await context.deps.records.read(review.artifactPath)).ok) {
    await context.deps.records.write(review.artifactPath, record);
  }
  return {
    ok: true,
    value: {
      post: { ...post, state: postedStateOf(review.session.comments, record, null) },
      notSubmitted: null,
    },
  };
}
