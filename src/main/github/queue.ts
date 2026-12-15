import * as z from "zod";
import { ReviewRequestId } from "../../shared/archive";
import { BranchName, CommitSha } from "../../shared/git";
import {
  AvatarUrl,
  DISPLAY_NAME_MAX,
  GitHubQueueItem,
  GitHubQueueStack,
  QUEUE_ITEMS_MAX,
  QUEUE_TEAMS_MAX,
  TITLE_MAX,
  type GitHubQueue,
  type GitHubQueueMine,
  type GitHubQueueRequest,
  type GitHubQueueResponse,
  type GitHubResult,
} from "../../shared/github-ipc";
import { GitHubOwner, parsePullRequestArg } from "../../shared/pull-request";
import type { QueueAnswer } from "../../shared/queue-watch";
import { authScope, type GitHubAuth, type GitHubClient } from "./client";
import { failureForErrors, runGraphql } from "./graphql";
import { GRAPHQL } from "./graphql-documents";

// The reader's review queue: the open pull requests they are a reviewer on, and where their own
// review of each stands, read in one GraphQL search (`graphql-documents.ts`'s `REVIEW_QUEUE`) and
// mapped to the wire's `GitHubQueue` (`shared/github-ipc.ts`). A read: `never-submit.test.ts`
// holds the document to a query, and admits its `search` root for the reason it gives there.
//
// **Which pull requests.** `review-involves:<login>`: those whose review was requested of the
// reader, directly or through a team, and those the reader has already reviewed — GitHub
// documents that this qualifier keeps a pull request listed after the review, where
// `review-requested:`, the dialog's inbox, drops it. So a pull request the reader reviewed and the
// author has since pushed to is still here, which is what a re-review needs. The login is the
// one the reader's `gh` is signed in as, never `@me`, whose meaning in this qualifier GitHub does
// not document; it enters the search only as a `QueueLogin`, held to a login's alphabet, so
// nothing can add a qualifier of its own through it.
//
// **Only the reader's `gh` asks it** (`connection.ts`'s `queueAsk`): GitHub's GraphQL answers
// nobody anonymously, and a pasted fine-grained token covers one owner and would quietly narrow
// the queue to it (the inbox's reason). With nobody to ask as it answers `noToken` and sends
// nothing.
//
// **One row costs that row.** Every node is read on its own: one that is not a pull request, one
// GitHub withheld (a null beside an error, for an organisation the sign-in cannot see), or one
// that does not parse — a state GitHub adds later among them — is dropped, never a failure of
// the whole answer. Only no `search` at all fails it, by its errors' `type` (`graphql.ts`).
//
// **Built from the published schema.** No live answer was available when this was written: the
// fields, the enums and what is nullable are those of `schema.docs.graphql` from docs.github.com
// (read 2026-12-08), and the fixtures in `fixtures.ts` are built from it.

/** How long an answer is reused: `rest.ts`'s `PULL_REQUEST_MEMO_MS`, and for its reason — long
 * enough that entering the start screen twice asks once, short enough that a push the reader came
 * back for is GitHub's answer. A Refresh asks past it (`fresh`). */
export const QUEUE_MEMO_MS = 60_000;

/** A login as the search may hold it: GitHub's login alphabet (`GitHubOwner`: letters, digits,
 * `-`, `_`), so it is one token of the query. Branded, so a parse here is the only way to make
 * one: no string typed elsewhere reaches `reviewQueueQuery`. */
export const QueueLogin = GitHubOwner.brand<"QueueLogin">();
export type QueueLogin = z.infer<typeof QueueLogin>;

/** The queue's question: the reader's, asked as their `gh` under the login it is signed in as —
 * or nobody's, with no `gh` ready. */
export type QueueAsk = { kind: "me"; auth: GitHubAuth; login: QueueLogin } | { kind: "nobody" };

/** The search for the open pull requests `login` is involved in as a reviewer, most recently
 * updated first. `archived:false` because an archived repository's pull request can no longer
 * be reviewed. The client sends it as a GraphQL variable, never inside the document. */
export function reviewQueueQuery(login: QueueLogin): string {
  return `is:pr is:open archived:false review-involves:${login} sort:updated-desc`;
}

const RawQueue = z.object({
  search: z.object({
    issueCount: z.int().nonnegative(),
    // Read one at a time (`queueItem`): a node GitHub shaped unexpectedly costs that row.
    nodes: z.array(z.unknown()).nullable(),
  }),
});

const PullRequestReviewState = z.enum([
  "APPROVED",
  "CHANGES_REQUESTED",
  "COMMENTED",
  "DISMISSED",
  "PENDING",
]);

const RawQueueNode = z.object({
  kind: z.literal("PullRequest"),
  number: z.int(),
  title: z.string(),
  url: z.string(),
  isDraft: z.boolean(),
  updatedAt: z.string(),
  headRefOid: z.string(),
  baseRefName: z.string(),
  author: z.object({ login: z.string(), avatarUrl: z.unknown().optional() }).nullable(),
  repository: z.object({ nameWithOwner: z.string() }),
  viewerLatestReview: z
    .object({
      state: PullRequestReviewState,
      submittedAt: z.string().nullable(),
      commit: z.object({ oid: z.string() }).nullable(),
    })
    .nullable(),
  viewerLatestReviewRequest: z.object({ id: z.string() }).nullable(),
  // Read on their own (`changedLinesOf`, `teamsOf`): a count or a request misshapen costs that fact.
  additions: z.unknown().optional(),
  deletions: z.unknown().optional(),
  reviewRequests: z.unknown().optional(),
  // Read on their own (`stackOf`): a stack GitHub shaped unexpectedly costs the stack, not the row.
  stack: z.unknown().optional(),
  stackEntry: z.unknown().optional(),
});
type RawQueueNode = z.infer<typeof RawQueueNode>;

/** A review's state as the wire names it, or null for a pending one: a draft only its author can
 * see is not a review the author got. */
function mineState(state: z.infer<typeof PullRequestReviewState>): GitHubQueueMine["state"] | null {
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

/** The reader's latest submitted review, or null for none (or only a pending one). A time or a
 * commit GitHub did not give, or gave in a shape the wire does not take, is null on its own. */
function mineOf(review: RawQueueNode["viewerLatestReview"]): GitHubQueueMine | null {
  const state = review === null ? null : mineState(review.state);
  if (review === null || state === null) {
    return null;
  }
  const at = z.iso.datetime({ offset: true }).safeParse(review.submittedAt);
  const commit = CommitSha.safeParse(review.commit?.oid);
  return { state, at: at.success ? at.data : null, commit: commit.success ? commit.data : null };
}

const RawStack = z.object({ number: z.int(), size: z.int(), baseRefName: z.string() });
const RawStackEntry = z.object({ position: z.int() });

/** Where the pull request stands in a GitHub stack, or null outside one or for a shape the wire
 * does not take. */
function stackOf(stack: unknown, entry: unknown): GitHubQueueStack | null {
  const rawStack = RawStack.safeParse(stack);
  const rawEntry = RawStackEntry.safeParse(entry);
  if (!rawStack.success || !rawEntry.success) {
    return null;
  }
  const trunk = BranchName.safeParse(rawStack.data.baseRefName);
  const read = GitHubQueueStack.safeParse({
    number: rawStack.data.number,
    size: rawStack.data.size,
    trunk: trunk.success ? trunk.data : null,
    position: rawEntry.data.position,
  });
  return read.success ? read.data : null;
}

const Count = z.int().nonnegative();

/** Lines added plus deleted, or null when GitHub gave no count. */
function changedLinesOf(additions: unknown, deletions: unknown): number | null {
  const added = Count.safeParse(additions);
  const deleted = Count.safeParse(deletions);
  return added.success && deleted.success ? added.data + deleted.data : null;
}

const RawReviewRequests = z.object({
  nodes: z
    .array(
      z
        .object({ requestedReviewer: z.object({ combinedSlug: z.string().optional() }).nullable() })
        .nullable(),
    )
    .max(QUEUE_TEAMS_MAX),
});

/** The `org/team` slugs whose review is requested, or null when GitHub's answer did not read. */
function teamsOf(raw: unknown): string[] | null {
  const read = RawReviewRequests.safeParse(raw);
  if (!read.success) {
    return null;
  }
  return read.data.nodes.flatMap((node) => {
    const slug = node?.requestedReviewer?.combinedSlug;
    return slug === undefined || slug === "" || slug.length > DISPLAY_NAME_MAX ? [] : [slug];
  });
}

/** A login as the wire shows it, or null: a deleted account, an empty one, or one past the bound. */
function displayName(login: string | undefined): string | null {
  return login === undefined || login === "" || login.length > DISPLAY_NAME_MAX ? null : login;
}

/** A search node as a queue row, or null when it is not one the app can act on: not a pull
 * request, withheld, or misshapen. The pull request is read out of the node's own address by the
 * parser a pasted address goes through, as an inbox row's is, and held to the node's number and
 * repository, so the row and the facts beside it name one pull request. */
function queueItem(raw: unknown): GitHubQueueItem | null {
  const node = RawQueueNode.safeParse(raw);
  if (!node.success) {
    return null;
  }
  const value = node.data;
  const read = parsePullRequestArg(value.url);
  if (!read.ok || read.arg.kind !== "pullRequest") {
    return null;
  }
  const pullRequest = read.arg.pullRequest;
  if (
    pullRequest.number !== value.number ||
    `${pullRequest.owner}/${pullRequest.repo}`.toLowerCase() !==
      value.repository.nameWithOwner.toLowerCase()
  ) {
    return null;
  }
  const stack = stackOf(value.stack, value.stackEntry);
  const avatar = AvatarUrl.safeParse(value.author?.avatarUrl);
  const base = BranchName.safeParse(value.baseRefName);
  const request = ReviewRequestId.safeParse(value.viewerLatestReviewRequest?.id);
  const changedLines = changedLinesOf(value.additions, value.deletions);
  const teams = teamsOf(value.reviewRequests);
  const row = GitHubQueueItem.safeParse({
    pullRequest,
    title: value.title.slice(0, TITLE_MAX),
    author: displayName(value.author?.login),
    draft: value.isDraft,
    updatedAt: value.updatedAt,
    base: base.success ? base.data : null,
    head: value.headRefOid,
    requested: value.viewerLatestReviewRequest !== null,
    mine: mineOf(value.viewerLatestReview),
    ...(stack === null ? {} : { stack }),
    ...(avatar.success ? { avatar: avatar.data } : {}),
    ...(request.success ? { request: request.data } : {}),
    ...(changedLines === null ? {} : { changedLines }),
    ...(teams === null ? {} : { teams }),
  });
  return row.success ? row.data : null;
}

/** One page of the queue, asked as `auth` for `login`'s pull requests. */
export async function getReviewQueue(
  client: GitHubClient,
  auth: GitHubAuth,
  login: QueueLogin,
  now: number,
): Promise<GitHubResult<GitHubQueue>> {
  const answer = await runGraphql(
    client,
    auth,
    GRAPHQL.REVIEW_QUEUE,
    { q: reviewQueueQuery(login), first: QUEUE_ITEMS_MAX },
    RawQueue,
  );
  if (!answer.ok) {
    return answer;
  }
  const { data, errors } = answer.value;
  if (data === null) {
    return { ok: false, failure: failureForErrors(errors, now) };
  }
  return {
    ok: true,
    value: {
      items: (data.search.nodes ?? [])
        .flatMap((node) => queueItem(node) ?? [])
        .slice(0, QUEUE_ITEMS_MAX),
      total: data.search.issueCount,
    },
  };
}

/** How the queue is read: whether the answer must be GitHub's own now (`fresh`), past the memo. */
export type QueueReadOptions = { fresh?: boolean };

export type QueueReader = (
  ask: { auth: GitHubAuth; login: QueueLogin },
  options: QueueReadOptions,
) => Promise<GitHubResult<GitHubQueue>>;

/** The `github:review-queue` answer: asked as the reader's `gh` when `ask` finds it ready, and
 * with nobody to ask as, `noToken` without a request. */
export async function answerQueue(
  request: GitHubQueueRequest,
  ask: () => Promise<QueueAsk>,
  read: QueueReader,
): Promise<GitHubQueueResponse> {
  const asked = await ask();
  switch (asked.kind) {
    case "nobody":
      return { ok: false, failure: { code: "noToken" } };
    case "me":
      return read(
        { auth: asked.auth, login: asked.login },
        request.fresh === true ? { fresh: true } : {},
      );
  }
}

/** The newest answer the reader has had for an ask, without a request, or null for none. */
export type QueuePeek = (ask: { auth: GitHubAuth; login: QueueLogin }) => QueueAnswer | null;

/** The queue's reader, and a look at what it last answered. */
export type QueueReaders = { read: QueueReader; peek: QueuePeek };

/** One ask of the review queue for main's background check: nobody to ask as (no `gh` ready, or an
 * exposed run), or the login asked about and GitHub's answer. */
export type QueueCheck =
  | { kind: "nobody" }
  | { kind: "asked"; login: QueueLogin; answer: GitHubResult<GitHubQueue> };

/** The review queue as main's background check reads it (`handlers.ts` binds it). */
export type QueueReads = {
  /** Asks as `connection.ts`'s `queueAsk` says, past the memo when `fresh`. */
  ask: (fresh: boolean) => Promise<QueueCheck>;
  /** The newest answer the reader holds for `login`, asked as that login's `gh`, without a request. */
  peek: (login: QueueLogin) => QueueAnswer | null;
};

/** `getReviewQueue`, an answer reused for `QUEUE_MEMO_MS` and a concurrent second ask waiting on
 * the first. Keyed by who asked (`authScope`) and the login, case-folded, as `activity.ts`'s
 * reader is and for its reason: one sign-in's answer is never served to another, so a
 * `gh auth switch` gets the new account's queue. Only answers are kept; a failure is asked again.
 * A `fresh` read asks GitHub regardless and keeps what it answers.
 *
 * `peek` is for main's background check (`main/queue-watch/`): when the reader looks at the start
 * screen, the answer the window drew is part of what they saw, and the check takes it as seen
 * without asking GitHub again. So beside the memo, each key keeps its newest successful answer
 * with the time it arrived, never swept with the memo: an answer an hour old is still what the
 * reader may have on screen, and the check compares its time with its own last check before it
 * uses it. One entry per sign-in and login, so it stays as small as the accounts on the machine. */
export function createQueueReader(
  client: GitHubClient,
  options: { now?: () => number; memoMs?: number } = {},
): QueueReaders {
  const now = options.now ?? Date.now;
  const memoMs = options.memoMs ?? QUEUE_MEMO_MS;
  const answers = new Map<string, { at: number; answer: Promise<GitHubResult<GitHubQueue>> }>();
  const newest = new Map<string, QueueAnswer>();
  const keyOf = (ask: { auth: GitHubAuth; login: QueueLogin }): string =>
    `${authScope(ask.auth)}|${ask.login.toLowerCase()}`;
  const read: QueueReader = (ask, how) => {
    const key = keyOf(ask);
    const kept = answers.get(key);
    if (how.fresh !== true && kept !== undefined && now() - kept.at < memoMs) {
      return kept.answer;
    }
    const answer = getReviewQueue(client, ask.auth, ask.login, now()).then((result) => {
      if (!result.ok && answers.get(key)?.answer === answer) {
        answers.delete(key);
      }
      if (result.ok) {
        const at = now();
        // Two asks out at once may answer out of order; the later arrival is the newer answer.
        if ((newest.get(key)?.at ?? -Infinity) <= at) {
          newest.set(key, { queue: result.value, at });
        }
      }
      return result;
    });
    answers.set(key, { at: now(), answer });
    for (const [other, entry] of answers) {
      if (now() - entry.at >= memoMs) {
        answers.delete(other);
      }
    }
    return answer;
  };
  return { read, peek: (ask) => newest.get(keyOf(ask)) ?? null };
}
