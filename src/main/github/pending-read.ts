import * as z from "zod";
import type { GitHubResult } from "../../shared/github-ipc";
import { GitHubNodeId, type GitHubCommentUrl } from "../../shared/github-posting";
import type { PullRequest } from "../../shared/pull-request";
import type { GitHubAuth, GitHubClient } from "./client";
import { GRAPHQL } from "./graphql-documents";
import {
  commentUrl,
  errorsAt,
  failureForErrors,
  notFoundAt,
  required,
  runGraphql,
} from "./graphql-run";

export type DiffSide = "LEFT" | "RIGHT";

export type PendingComment = {
  id: string;
  path: string;
  line: number | null;
  startLine: number | null;
  side: DiffSide | null;
  startSide: DiffSide | null;
  body: string;
  url: GitHubCommentUrl | null;
};

export type PendingReview = {
  id: string;
  commit: string | null;
  comments: PendingComment[];
  complete: boolean;
};

export type PendingLookup = {
  pullRequestId: string;
  mine: PendingReview[];
};

const RawSide = z.enum(["LEFT", "RIGHT"]);

const RawPendingComment = z.object({
  id: GitHubNodeId,
  path: z.string(),
  line: z.int().nullable(),
  originalLine: z.int().nullable(),
  startLine: z.int().nullable(),
  originalStartLine: z.int().nullable(),
  body: z.string(),
  url: z.string().nullish(),
});

const RawPending = z.object({
  repository: z
    .object({
      pullRequest: z
        .object({
          id: GitHubNodeId,
          reviews: z
            .object({
              nodes: z
                .array(
                  z
                    .object({
                      id: GitHubNodeId,
                      viewerDidAuthor: z.boolean(),
                      commit: z.object({ oid: z.string() }).nullable(),
                      comments: z.object({
                        pageInfo: z.object({ hasNextPage: z.boolean() }),
                        nodes: z.array(RawPendingComment.nullable()),
                      }),
                    })
                    .nullable(),
                )
                .nullable(),
            })
            .nullable(),
          reviewThreads: z
            .object({
              nodes: z
                .array(
                  z
                    .object({
                      diffSide: RawSide.nullable().catch(null),
                      startDiffSide: RawSide.nullable().catch(null),
                      comments: z.object({
                        nodes: z.array(z.object({ id: GitHubNodeId }).nullable()),
                      }),
                    })
                    .nullable(),
                )
                .nullable(),
            })
            .nullable()
            .catch(null),
        })
        .nullable(),
    })
    .nullable(),
});

export async function findPendingReview(
  client: GitHubClient,
  auth: GitHubAuth,
  pr: PullRequest,
  now: number,
): Promise<GitHubResult<PendingLookup>> {
  const answer = required(
    await runGraphql(
      client,
      auth,
      {
        document: GRAPHQL.PENDING_REVIEW,
        variables: { owner: pr.owner, repo: pr.repo, number: pr.number },
      },
      RawPending,
    ),
    now,
  );
  if (!answer.ok) {
    return answer;
  }
  const pullRequest = answer.value.repository?.pullRequest ?? null;
  if (pullRequest === null) {
    return { ok: false, failure: { code: "notFound" } };
  }
  const sides = new Map<string, { side: DiffSide | null; startSide: DiffSide | null }>();
  for (const thread of pullRequest.reviewThreads?.nodes ?? []) {
    const first = thread?.comments.nodes.find((node) => node !== null);
    if (thread !== null && first !== undefined && first !== null) {
      sides.set(first.id, { side: thread.diffSide, startSide: thread.startDiffSide });
    }
  }
  const mine = (pullRequest.reviews?.nodes ?? [])
    .flatMap((review) => (review === null || !review.viewerDidAuthor ? [] : [review]))
    .map((review) => ({
      id: review.id,
      commit: review.commit?.oid ?? null,
      complete: !review.comments.pageInfo.hasNextPage,
      comments: review.comments.nodes.flatMap((comment): PendingComment[] =>
        comment === null
          ? []
          : [
              {
                id: comment.id,
                path: comment.path,
                // Against the review's commit, not the pull request's head now.
                line: comment.originalLine ?? comment.line,
                startLine: comment.originalStartLine ?? comment.startLine,
                side: sides.get(comment.id)?.side ?? null,
                startSide: sides.get(comment.id)?.startSide ?? null,
                body: comment.body,
                url: commentUrl(comment.url),
              },
            ],
      ),
    }));
  return { ok: true, value: { pullRequestId: pullRequest.id, mine } };
}

const RawCommentState = z.object({
  node: z
    .object({
      id: GitHubNodeId.optional(),
      state: z.string().optional(),
      viewerDidAuthor: z.boolean().optional(),
    })
    .nullable(),
});

export type CommentState = "pendingMine" | "notPendingMine" | "gone";

export async function commentState(
  client: GitHubClient,
  auth: GitHubAuth,
  commentId: string,
  now: number,
): Promise<GitHubResult<CommentState>> {
  const answer = await runGraphql(
    client,
    auth,
    { document: GRAPHQL.COMMENT_STATE, variables: { id: commentId } },
    RawCommentState,
  );
  if (!answer.ok) {
    return answer;
  }
  const { data, errors } = answer.value;
  if (data?.node == null) {
    // Gone only when GitHub says so about this node; any other null (forbidden, SSO) says nothing about it.
    return notFoundAt(errors, ["node"])
      ? { ok: true, value: "gone" }
      : {
          ok: false,
          failure: failureForErrors(errorsAt(errors, ["node"]).concat(errors), now),
        };
  }
  const node = data.node;
  return {
    ok: true,
    value:
      node.state === "PENDING" && node.viewerDidAuthor === true ? "pendingMine" : "notPendingMine",
  };
}

const RawPostedReviews = z.object({
  nodes: z.array(
    z
      .object({
        id: GitHubNodeId.optional(),
        state: z.string().optional(),
        comments: z
          .object({
            pageInfo: z.object({ hasNextPage: z.boolean() }),
            nodes: z.array(z.object({ id: GitHubNodeId }).nullable()),
          })
          .optional(),
      })
      .nullable(),
  ),
});

export type PostedReview =
  | { kind: "gone" }
  | { kind: "submitted" }
  | { kind: "pending"; commentIds: ReadonlySet<string>; complete: boolean };

export async function postedReviews(
  client: GitHubClient,
  auth: GitHubAuth,
  ids: readonly string[],
  now: number,
): Promise<GitHubResult<Map<string, PostedReview>>> {
  const answer = await runGraphql(
    client,
    auth,
    { document: GRAPHQL.POSTED_REVIEWS, variables: { ids } },
    RawPostedReviews,
  );
  if (!answer.ok) {
    return answer;
  }
  const { data, errors } = answer.value;
  if (data === null) {
    return { ok: false, failure: failureForErrors(errors, now) };
  }
  if (data.nodes.length !== ids.length) {
    return { ok: false, failure: { code: "badResponse", status: null } };
  }
  const reviews = new Map<string, PostedReview>();
  for (const [index, id] of ids.entries()) {
    const node = data.nodes[index] ?? null;
    if (node === null) {
      if (!notFoundAt(errors, ["nodes", index])) {
        const here = errorsAt(errors, ["nodes", index]);
        return { ok: false, failure: failureForErrors(here.length > 0 ? here : errors, now) };
      }
      reviews.set(id, { kind: "gone" });
    } else if (node.state === "PENDING") {
      reviews.set(id, {
        kind: "pending",
        commentIds: new Set(
          (node.comments?.nodes ?? []).flatMap((comment) => (comment === null ? [] : [comment.id])),
        ),
        complete: node.comments?.pageInfo.hasNextPage !== true,
      });
    } else {
      reviews.set(id, { kind: "submitted" });
    }
  }
  return { ok: true, value: reviews };
}
