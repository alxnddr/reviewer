import * as z from "zod";
import type { CommitSha } from "../../shared/git";
import type { GitHubResult } from "../../shared/github-ipc";
import {
  GitHubNodeId,
  type GitHubCommentUrl,
  type ReviewSubmission,
} from "../../shared/github-posting";
import type { GitHubAuth, GitHubClient } from "./client";
import { GRAPHQL, SUBMIT_AS } from "./graphql-documents";
import { commentUrl, failureForErrors, notFoundAt, required, runGraphql } from "./graphql-run";

const RawStarted = z.object({
  addPullRequestReview: z
    .object({ pullRequestReview: z.object({ id: GitHubNodeId }).nullable() })
    .nullable(),
});

export type PendingStart = { pullRequestId: string; reviewedHead: CommitSha };

export async function startPendingReview(
  client: GitHubClient,
  auth: GitHubAuth,
  { pullRequestId, reviewedHead }: PendingStart,
  now: number,
): Promise<GitHubResult<string>> {
  const answer = required(
    await runGraphql(
      client,
      auth,
      {
        document: GRAPHQL.START_PENDING_REVIEW,
        variables: { pullRequestId, commitOID: reviewedHead },
      },
      RawStarted,
    ),
    now,
  );
  if (!answer.ok) {
    return answer;
  }
  const id = answer.value.addPullRequestReview?.pullRequestReview?.id ?? null;
  return id === null
    ? { ok: false, failure: { code: "badResponse", status: null } }
    : { ok: true, value: id };
}

export type ThreadInput = {
  reviewId: string;
  path: string;
  side: "LEFT" | "RIGHT";
  startLine: number;
  endLine: number;
  body: string;
};

export function threadVariables(input: ThreadInput): Record<string, unknown> {
  return {
    reviewId: input.reviewId,
    path: input.path,
    line: input.endLine,
    side: input.side,
    body: input.body,
    ...(input.startLine === input.endLine
      ? {}
      : { startLine: input.startLine, startSide: input.side }),
  };
}

const RawThread = z.object({
  addPullRequestReviewThread: z
    .object({
      thread: z
        .object({
          id: GitHubNodeId,
          comments: z.object({
            nodes: z.array(
              z
                .object({ id: GitHubNodeId, state: z.string().max(32), url: z.string().nullish() })
                .nullable(),
            ),
          }),
        })
        .nullable(),
    })
    .nullable(),
});

export type AddedThread =
  | {
      kind: "added";
      threadId: string;
      commentId: string;
      pending: boolean;
      url: GitHubCommentUrl | null;
    }
  | { kind: "notInDiff" };

export async function addPendingThread(
  client: GitHubClient,
  auth: GitHubAuth,
  input: ThreadInput,
  now: number,
): Promise<GitHubResult<AddedThread>> {
  const answer = await runGraphql(
    client,
    auth,
    { document: GRAPHQL.ADD_PENDING_THREAD, variables: threadVariables(input) },
    RawThread,
  );
  if (!answer.ok) {
    return answer;
  }
  const { data, errors } = answer.value;
  const payload = data?.addPullRequestReviewThread ?? null;
  if (payload === null) {
    return { ok: false, failure: failureForErrors(errors, now) };
  }
  if (payload.thread === null) {
    // Whatever error rode along, a null thread is GitHub declining the line.
    return { ok: true, value: { kind: "notInDiff" } };
  }
  const comment = payload.thread.comments.nodes.find((node) => node !== null) ?? null;
  return comment === null
    ? { ok: false, failure: { code: "badResponse", status: null } }
    : {
        ok: true,
        value: {
          kind: "added",
          threadId: payload.thread.id,
          commentId: comment.id,
          pending: comment.state === "PENDING",
          url: commentUrl(comment.url),
        },
      };
}

const RawDeleted = z.object({
  deletePullRequestReviewComment: z
    .object({ pullRequestReviewComment: z.object({ id: GitHubNodeId }).nullable() })
    .nullable(),
});

export async function deletePendingComment(
  client: GitHubClient,
  auth: GitHubAuth,
  commentId: string,
  now: number,
): Promise<GitHubResult<void>> {
  const answer = await runGraphql(
    client,
    auth,
    { document: GRAPHQL.DELETE_PENDING_COMMENT, variables: { id: commentId } },
    RawDeleted,
  );
  if (!answer.ok) {
    return answer;
  }
  const { data, errors } = answer.value;
  if (
    data?.deletePullRequestReviewComment != null ||
    notFoundAt(errors, ["deletePullRequestReviewComment"])
  ) {
    return { ok: true, value: undefined };
  }
  return { ok: false, failure: failureForErrors(errors, now) };
}

const RawSubmitted = z
  .record(
    z.string(),
    z
      .object({
        pullRequestReview: z.object({ id: GitHubNodeId, state: z.string().max(64) }).nullable(),
      })
      .nullable(),
  )
  .refine((data) => Object.keys(data).length === 1);

export async function submitPendingReview(
  client: GitHubClient,
  auth: GitHubAuth,
  input: { reviewId: string; submitAs: ReviewSubmission; summary: string },
  now: number,
): Promise<GitHubResult<void>> {
  const answer = await runGraphql(
    client,
    auth,
    {
      document: GRAPHQL.SUBMIT_REVIEW,
      variables: {
        reviewId: input.reviewId,
        submitAs: SUBMIT_AS[input.submitAs],
        ...(input.summary.trim() === "" ? {} : { body: input.summary }),
      },
    },
    RawSubmitted,
  );
  if (!answer.ok) {
    return answer;
  }
  const { data, errors } = answer.value;
  const review = data === null ? null : (Object.values(data)[0]?.pullRequestReview ?? null);
  if (review === null) {
    return { ok: false, failure: failureForErrors(errors, now) };
  }
  return review.state === "PENDING"
    ? { ok: false, failure: { code: "badResponse", status: null } }
    : { ok: true, value: undefined };
}
