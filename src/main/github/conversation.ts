import * as z from "zod";
import { CommitSha } from "../../shared/git";
import { DISPLAY_NAME_MAX, TITLE_MAX, type GitHubResult } from "../../shared/github-ipc";
import type {
  ConversationAuthor,
  ConversationComment,
  ConversationRead,
  ConversationReview,
  ConversationReviewState,
  ConversationThread,
  CutText,
  PullRequestConversation,
} from "../../shared/history-conversation";
import type { PullRequest } from "../../shared/pull-request";
import type { GitHubAuth, GitHubClient } from "./client";
import { commentUrl, failureForErrors, runGraphql } from "./graphql";
import { GRAPHQL } from "./graphql-documents";

export const CONVERSATION_THREADS_MAX = 100;
export const CONVERSATION_COMMENTS_MAX = 30;
export const CONVERSATION_REVIEWS_MAX = 50;
export const COMMENT_TEXT_MAX = 4000;
export const REVIEW_TEXT_MAX = 4000;

const RawActor = z.object({ kind: z.string().max(64), login: z.string() }).nullable();

const RawConnection = z.object({
  totalCount: z.int().nonnegative(),
  nodes: z.array(z.unknown()).nullable(),
});

const RawConversation = z.object({
  repository: z
    .object({
      pullRequest: z
        .object({
          title: z.unknown(),
          headRefOid: z.unknown(),
          author: z.unknown(),
          reviews: RawConnection.nullable(),
          reviewThreads: RawConnection.nullable(),
        })
        .nullable(),
    })
    .nullable(),
});

const ReviewStateName = z.enum([
  "APPROVED",
  "CHANGES_REQUESTED",
  "COMMENTED",
  "DISMISSED",
  "PENDING",
]);

const RawReview = z.object({
  state: z.string(),
  submittedAt: z.string().nullable(),
  body: z.string(),
  viewerDidAuthor: z.boolean(),
  author: RawActor,
  commit: z.object({ oid: z.string() }).nullable(),
});

const RawComment = z.object({
  url: z.string(),
  body: z.string(),
  createdAt: z.string(),
  viewerDidAuthor: z.boolean(),
  author: RawActor,
  originalCommit: z.object({ oid: z.string() }).nullable(),
});

const RawThread = z.object({
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  path: z.string().min(1),
  line: z.int().nullable(),
  originalLine: z.int().nullable(),
  comments: RawConnection,
});

export function cutText(text: string, max: number): CutText {
  if (text.length <= max) {
    return { text, cut: false };
  }
  const end = /[\uD800-\uDBFF]/u.test(text.charAt(max - 1)) ? max - 1 : max;
  return { text: text.slice(0, end), cut: true };
}

function authorOf(raw: z.infer<typeof RawActor>, reader: boolean): ConversationAuthor {
  return {
    // A deleted account is a null author.
    login: raw === null || raw.login === "" ? null : raw.login.slice(0, DISPLAY_NAME_MAX),
    bot: raw?.kind === "Bot",
    reader,
  };
}

function timeOf(raw: string | null): string | null {
  const at = z.iso.datetime({ offset: true }).safeParse(raw);
  return at.success ? at.data : null;
}

function commitOf(raw: { oid: string } | null | undefined): CommitSha | null {
  const commit = CommitSha.safeParse(raw?.oid);
  return commit.success ? commit.data : null;
}

function wireState(state: z.infer<typeof ReviewStateName>): ConversationReviewState | null {
  switch (state) {
    case "APPROVED":
      return "approved";
    case "CHANGES_REQUESTED":
      return "changesRequested";
    case "COMMENTED":
      return "commented";
    case "DISMISSED":
      return "dismissed";
    case "PENDING":
      return null;
  }
}

type ReviewRead = { kind: "review"; review: ConversationReview } | { kind: "pending" | "unread" };

function reviewOf(raw: unknown): ReviewRead {
  const parsed = RawReview.safeParse(raw);
  if (!parsed.success) {
    return { kind: "unread" };
  }
  const value = parsed.data;
  const named = ReviewStateName.safeParse(value.state);
  if (!named.success) {
    return { kind: "unread" };
  }
  const state = wireState(named.data);
  if (state === null) {
    return { kind: "pending" };
  }
  return {
    kind: "review",
    review: {
      author: authorOf(value.author, value.viewerDidAuthor),
      state,
      at: timeOf(value.submittedAt),
      commit: commitOf(value.commit),
      body: cutText(value.body, REVIEW_TEXT_MAX),
    },
  };
}

function commentOf(raw: unknown): ConversationComment | null {
  const parsed = RawComment.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  const value = parsed.data;
  return {
    author: authorOf(value.author, value.viewerDidAuthor),
    at: timeOf(value.createdAt),
    url: commentUrl(value.url),
    commit: commitOf(value.originalCommit),
    body: cutText(value.body, COMMENT_TEXT_MAX),
  };
}

function pastPage(connection: z.infer<typeof RawConnection>): number {
  return Math.max(0, connection.totalCount - (connection.nodes ?? []).length);
}

function threadOf(raw: unknown): ConversationThread | null {
  const parsed = RawThread.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  const value = parsed.data;
  const nodes = value.comments.nodes ?? [];
  const comments = nodes.flatMap((node) => commentOf(node) ?? []);
  return {
    path: value.path,
    line: value.line,
    originalLine: value.originalLine,
    resolved: value.isResolved,
    outdated: value.isOutdated,
    comments,
    unread: pastPage(value.comments) + nodes.length - comments.length,
  };
}

export function conversationOf(
  pullRequest: NonNullable<
    NonNullable<z.infer<typeof RawConversation>["repository"]>["pullRequest"]
  >,
): PullRequestConversation {
  const threadNodes = pullRequest.reviewThreads?.nodes ?? [];
  const threads = threadNodes.flatMap((node) => threadOf(node) ?? []);
  const reviewReads = (pullRequest.reviews?.nodes ?? []).map((node) => reviewOf(node));
  const title = z.string().safeParse(pullRequest.title);
  const author = RawActor.safeParse(pullRequest.author);
  const head = CommitSha.safeParse(pullRequest.headRefOid);
  return {
    title: title.success ? title.data.slice(0, TITLE_MAX) : null,
    author: author.success && author.data !== null ? authorOf(author.data, false) : null,
    head: head.success ? head.data : null,
    threads,
    threadsUnread:
      (pullRequest.reviewThreads === null ? 0 : pastPage(pullRequest.reviewThreads)) +
      threadNodes.length -
      threads.length,
    reviews: reviewReads.flatMap((read) => (read.kind === "review" ? [read.review] : [])),
    reviewsUnread:
      (pullRequest.reviews === null ? 0 : pastPage(pullRequest.reviews)) +
      reviewReads.filter((read) => read.kind === "unread").length,
  };
}

export async function getPullRequestConversation(
  client: GitHubClient,
  pr: PullRequest,
  auth: GitHubAuth,
  now: number,
): Promise<GitHubResult<PullRequestConversation>> {
  const answer = await runGraphql(
    client,
    auth,
    GRAPHQL.PULL_REQUEST_CONVERSATION,
    { owner: pr.owner, repo: pr.repo, number: pr.number },
    RawConversation,
  );
  if (!answer.ok) {
    return answer;
  }
  const { data, errors } = answer.value;
  const pullRequest = data?.repository?.pullRequest ?? null;
  if (pullRequest === null) {
    return {
      ok: false,
      failure: errors.length > 0 ? failureForErrors(errors, now) : { code: "notFound" },
    };
  }
  return { ok: true, value: conversationOf(pullRequest) };
}

export async function readConversation(
  client: GitHubClient,
  authFor: () => Promise<GitHubAuth | null>,
  pr: PullRequest,
  now: number,
): Promise<ConversationRead> {
  const auth = await authFor();
  if (auth === null) {
    return { kind: "unavailable", failure: { code: "noToken" } };
  }
  const read = await getPullRequestConversation(client, pr, auth, now);
  return read.ok
    ? { kind: "read", conversation: read.value }
    : { kind: "unavailable", failure: read.failure };
}
