import * as z from "zod";
import { ReviewRequestId } from "../../shared/archive";
import { BranchName } from "../../shared/git";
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
import { GitHubOwner, parsePullRequestArg, type PullRequest } from "../../shared/pull-request";
import type { QueueAnswer } from "../../shared/queue-watch";
import type { GitHubAuth, GitHubClient } from "./client";
import { failureForErrors, runGraphql } from "./graphql-run";
import { GRAPHQL } from "./graphql-documents";
import { createAnswerMemo, memoKey, type MemoOptions } from "./memo";
import {
  commitOf,
  displayName,
  isoTime,
  PullRequestReviewState,
  RawStackEntry,
  submittedState,
} from "./wire";

export const QueueLogin = GitHubOwner.brand<"QueueLogin">();
export type QueueLogin = z.infer<typeof QueueLogin>;

export type QueueAsk = { kind: "me"; auth: GitHubAuth; login: QueueLogin } | { kind: "nobody" };

export function reviewQueueQuery(login: QueueLogin): string {
  return `is:pr is:open archived:false review-involves:${login} sort:updated-desc`;
}

const RawQueue = z.object({
  search: z.object({
    issueCount: z.int().nonnegative(),
    nodes: z.array(z.unknown()).nullable(),
  }),
});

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
  additions: z.unknown().optional(),
  deletions: z.unknown().optional(),
  reviewRequests: z.unknown().optional(),
  stack: z.unknown().optional(),
  stackEntry: z.unknown().optional(),
});
type RawQueueNode = z.infer<typeof RawQueueNode>;

function mineOf(review: RawQueueNode["viewerLatestReview"]): GitHubQueueMine | null {
  const state = review === null ? null : submittedState(review.state);
  if (review === null || state === null) {
    return null;
  }
  return { state, at: isoTime(review.submittedAt), commit: commitOf(review.commit) };
}

const RawStack = z.object({ number: z.int(), size: z.int(), baseRefName: z.string() });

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

function pullRequestOf(value: RawQueueNode): PullRequest | null {
  const read = parsePullRequestArg(value.url);
  if (!read.ok || read.arg.kind !== "pullRequest") {
    return null;
  }
  const pullRequest = read.arg.pullRequest;
  return pullRequest.number === value.number &&
    `${pullRequest.owner}/${pullRequest.repo}`.toLowerCase() ===
      value.repository.nameWithOwner.toLowerCase()
    ? pullRequest
    : null;
}

function extrasOf(value: RawQueueNode): Partial<GitHubQueueItem> {
  const stack = stackOf(value.stack, value.stackEntry);
  const avatar = AvatarUrl.safeParse(value.author?.avatarUrl);
  const request = ReviewRequestId.safeParse(value.viewerLatestReviewRequest?.id);
  const changedLines = changedLinesOf(value.additions, value.deletions);
  const teams = teamsOf(value.reviewRequests);
  return {
    ...(stack === null ? {} : { stack }),
    ...(avatar.success ? { avatar: avatar.data } : {}),
    ...(request.success ? { request: request.data } : {}),
    ...(changedLines === null ? {} : { changedLines }),
    ...(teams === null ? {} : { teams }),
  };
}

function queueItem(raw: unknown): GitHubQueueItem | null {
  const node = RawQueueNode.safeParse(raw);
  const pullRequest = node.success ? pullRequestOf(node.data) : null;
  if (!node.success || pullRequest === null) {
    return null;
  }
  const value = node.data;
  const base = BranchName.safeParse(value.baseRefName);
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
    ...extrasOf(value),
  });
  return row.success ? row.data : null;
}

export async function getReviewQueue(
  client: GitHubClient,
  auth: GitHubAuth,
  login: QueueLogin,
  now: number,
): Promise<GitHubResult<GitHubQueue>> {
  const answer = await runGraphql(
    client,
    auth,
    {
      document: GRAPHQL.REVIEW_QUEUE,
      variables: { q: reviewQueueQuery(login), first: QUEUE_ITEMS_MAX },
    },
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

export type QueueReadOptions = { fresh?: boolean };

export type QueueReader = (
  ask: { auth: GitHubAuth; login: QueueLogin },
  options: QueueReadOptions,
) => Promise<GitHubResult<GitHubQueue>>;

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

export type QueuePeek = (ask: { auth: GitHubAuth; login: QueueLogin }) => QueueAnswer | null;

export type QueueReaders = { read: QueueReader; peek: QueuePeek };

export type QueueCheck =
  | { kind: "nobody" }
  | { kind: "asked"; login: QueueLogin; answer: GitHubResult<GitHubQueue> };

export type QueueReads = {
  ask: (fresh: boolean) => Promise<QueueCheck>;
  peek: (login: QueueLogin) => QueueAnswer | null;
};

export function createQueueReader(client: GitHubClient, options: MemoOptions = {}): QueueReaders {
  const now = options.now ?? Date.now;
  const memo = createAnswerMemo<GitHubQueue>(options);
  const newest = new Map<string, QueueAnswer>();
  const keyOf = (ask: { auth: GitHubAuth; login: QueueLogin }): string =>
    memoKey(ask.auth, ask.login);
  const keepNewest = (key: string, result: GitHubResult<GitHubQueue>): void => {
    if (!result.ok) {
      return;
    }
    const at = now();
    // Two asks out at once may answer out of order; the later arrival is the newer answer.
    if ((newest.get(key)?.at ?? -Infinity) <= at) {
      newest.set(key, { queue: result.value, at });
    }
  };
  const read: QueueReader = (ask, how) => {
    const key = keyOf(ask);
    return memo(key, how.fresh === true, async () => {
      const result = await getReviewQueue(client, ask.auth, ask.login, now());
      keepNewest(key, result);
      return result;
    });
  };
  return { read, peek: (ask) => newest.get(keyOf(ask)) ?? null };
}
