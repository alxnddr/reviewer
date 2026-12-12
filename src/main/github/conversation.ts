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
} from "../../shared/pull-request-history";
import type { PullRequest } from "../../shared/pull-request";
import type { GitHubAuth, GitHubClient } from "./client";
import { commentUrl, failureForErrors, runGraphql } from "./graphql";
import { GRAPHQL } from "./graphql-documents";

// The conversation on a pull request — its review threads with every comment's author, time and
// text, and its submitted reviews with their state, commit and text — read in one GraphQL query
// (`graphql-documents.ts`'s `PULL_REQUEST_CONVERSATION`) for the history file an agent reads before
// a re-review (`shared/pull-request-history.ts`, `main/pull-request/history.ts`). A read:
// `never-submit.test.ts` holds the document to a query.
//
// **One item costs that item.** Threads, comments and reviews are each read on their own: one
// GitHub shaped unexpectedly, withheld (a null beside an error), or in a state this file does not
// know is left out and counted as not read, never a failure of the whole answer. Only a missing
// pull request, or no data at all, fails it, by its errors' `type` (`graphql.ts`).
//
// **A pending review is not a review the author got.** GitHub lists the asker's own pending review
// among the reviews; it is dropped here, and not counted as missing either — nobody but the reader
// has seen it.
//
// **Asked with a credential, never anonymously.** GitHub's GraphQL answers nobody anonymously, so
// with nobody to ask as (`connection.ts`'s `authFor` answering null) this answers `noToken` and
// sends nothing — the activity read's rule (`activity.ts`). No memo: the history is written when a
// prompt is built, which is when the newest replies matter.
//
// **Built from the published schema.** No live answer was available when this was written: the
// fields, the enums and what is nullable are those of `schema.docs.graphql` from docs.github.com
// (read 2026-12-08), and the fixtures in `fixtures.ts` are built from it.

/** The most review threads read, oldest first: the document's `reviewThreads(first: 100)`. */
export const CONVERSATION_THREADS_MAX = 100;
/** The most comments read per thread, in order: the document's `comments(first: 30)`. A finding
 * and its replies rarely run past a handful; past thirty the file says the rest is not there. */
export const CONVERSATION_COMMENTS_MAX = 30;
/** The most submitted reviews read, newest: the document's `reviews(last: 50)`. */
export const CONVERSATION_REVIEWS_MAX = 50;
/** The most characters kept of one comment. A reply is a paragraph or two; a pasted log is not
 * what a re-review reads it for, and thirty comments in a hundred threads must stay a file an
 * agent reads whole. */
export const COMMENT_TEXT_MAX = 4000;
/** The most characters kept of one review's text. A bot's review summary can run to pages of
 * tables; the verdict is in its first screen. */
export const REVIEW_TEXT_MAX = 4000;

const RawActor = z.object({ kind: z.string().max(64), login: z.string() }).nullable();

const RawConnection = z.object({
  totalCount: z.int().nonnegative(),
  // Read one at a time: a node GitHub shaped unexpectedly costs that one.
  nodes: z.array(z.unknown()).nullable(),
});

/** The pull request, each part left loose until its own schema reads it. */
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

/** `PullRequestReviewState`, leniently: a state GitHub adds later drops the one review. */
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

/** At most `max` characters of `text`, and whether that cut it. A cut that would split a
 * surrogate pair stops one short, so the file never holds half a character. */
export function cutText(text: string, max: number): CutText {
  if (text.length <= max) {
    return { text, cut: false };
  }
  const end = /[\uD800-\uDBFF]/u.test(text.charAt(max - 1)) ? max - 1 : max;
  return { text: text.slice(0, end), cut: true };
}

function authorOf(raw: z.infer<typeof RawActor>, reader: boolean): ConversationAuthor {
  return {
    // A deleted account is a null author; a login past the bound is kept to it.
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

/** A review's state on the wire, or null for a pending one: a draft only its author can see is
 * not a review the author got. */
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

/** One review, or why it is not here: pending (left out, never counted), or not readable. */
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

/** How many items GitHub has that were not answered: past the page, by its own count. */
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

/** GitHub's answer as the history reads it. Pure, for its tests. */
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

/** One pull request's conversation, asked as `auth`. */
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
      failure: errors.length > 0 ? failureForErrors(errors, auth, now) : { code: "notFound" },
    };
  }
  return { ok: true, value: conversationOf(pullRequest) };
}

/** The conversation as the history takes it: asked as whoever `authFor` names for the pull
 * request's owner, and with nobody to ask as, `noToken` without a request. */
export async function readConversation(
  client: GitHubClient,
  authFor: (owner: string) => Promise<GitHubAuth | null>,
  pr: PullRequest,
  now: number,
): Promise<ConversationRead> {
  const auth = await authFor(pr.owner);
  if (auth === null) {
    return { kind: "unavailable", failure: { code: "noToken" } };
  }
  const read = await getPullRequestConversation(client, pr, auth, now);
  return read.ok
    ? { kind: "read", conversation: read.value }
    : { kind: "unavailable", failure: read.failure };
}
