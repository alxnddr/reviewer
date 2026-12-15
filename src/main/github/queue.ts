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

export const QUEUE_MEMO_MS = 60_000;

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
  additions: z.unknown().optional(),
  deletions: z.unknown().optional(),
  reviewRequests: z.unknown().optional(),
  stack: z.unknown().optional(),
  stackEntry: z.unknown().optional(),
});
type RawQueueNode = z.infer<typeof RawQueueNode>;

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

function displayName(login: string | undefined): string | null {
  return login === undefined || login === "" || login.length > DISPLAY_NAME_MAX ? null : login;
}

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
