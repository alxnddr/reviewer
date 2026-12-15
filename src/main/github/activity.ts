import * as z from "zod";
import { BranchName, CommitSha } from "../../shared/git";
import {
  GitHubClosingIssue,
  GitHubPullRequestStack,
  GitHubReviewThread,
  GitHubStackLayer,
  isGitHubWebUrl,
  TITLE_MAX,
  type GitHubPullRequestActivity,
  type GitHubPullRequestActivityResponse,
  type GitHubPullRequestRequest,
  type GitHubResult,
} from "../../shared/github-ipc";
import { GitHubRepo, pullRequestLabel, type PullRequest } from "../../shared/pull-request";
import type { GitHubAuth, GitHubClient } from "./client";
import { checksOf } from "./activity-checks";
import { requestedOf, reviewsOf } from "./activity-reviews";
import { failureForErrors, runGraphql } from "./graphql-run";
import { GRAPHQL } from "./graphql-documents";
import { createAnswerMemo, memoKey, type MemoOptions } from "./memo";
import { displayName, RawActor, RawStackEntry } from "./wire";

const RawThreads = z.object({
  totalCount: z.int().nonnegative(),
  nodes: z.array(z.unknown()),
});
const RawThread = z.object({
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  path: z.string(),
  diffSide: z.enum(["LEFT", "RIGHT"]),
  line: z.int().nullable(),
  startLine: z.int().nullable(),
  originalLine: z.int().nullable(),
  originalStartLine: z.int().nullable(),
  comments: z.object({
    nodes: z.array(
      z
        .object({
          url: z.string(),
          author: RawActor,
          originalCommit: z.object({ oid: z.string() }).nullable(),
        })
        .nullable(),
    ),
  }),
});

const RawClosing = z.object({
  nodes: z.array(
    z
      .object({
        number: z.int(),
        title: z.string(),
        url: z.string(),
        repository: z.object({ nameWithOwner: z.string() }),
      })
      .nullable(),
  ),
});

const RawActivity = z.object({
  repository: z
    .object({
      pullRequest: z
        .object({
          headRefOid: z.unknown(),
          commits: z.unknown(),
          latestOpinionatedReviews: z.unknown(),
          latestReviews: z.unknown(),
          reviewRequests: z.unknown(),
          reviewThreads: z.unknown(),
          closingIssuesReferences: z.unknown(),
          stack: z.unknown().optional(),
          stackEntry: z.unknown().optional(),
        })
        .nullable(),
    })
    .nullable(),
});

function spanOf(start: number | null, end: number | null): GitHubReviewThread["lines"] {
  if (end === null || end < 1) {
    return null;
  }
  const first = start === null || start < 1 ? end : start;
  return { start: Math.min(first, end), end: Math.max(first, end) };
}

function threadOf(raw: unknown): GitHubReviewThread | null {
  const thread = RawThread.safeParse(raw);
  if (!thread.success) {
    return null;
  }
  const value = thread.data;
  const first = value.comments.nodes.find((node) => node !== null) ?? null;
  const commit = CommitSha.safeParse(first?.originalCommit?.oid);
  const originalLines = spanOf(value.originalStartLine, value.originalLine);
  const parsed = GitHubReviewThread.safeParse({
    path: value.path,
    side: value.diffSide,
    resolved: value.isResolved,
    outdated: value.isOutdated,
    lines: spanOf(value.startLine, value.line),
    original:
      commit.success && originalLines !== null
        ? { commit: commit.data, lines: originalLines }
        : null,
    author: displayName(first?.author?.login),
    bot: first?.author?.kind === "Bot",
    url: first !== null && isGitHubWebUrl(first.url) ? first.url : null,
  });
  return parsed.success ? parsed.data : null;
}

function threadsOf(raw: unknown): Pick<GitHubPullRequestActivity, "threads" | "threadCount"> {
  const threads = RawThreads.safeParse(raw);
  if (!threads.success) {
    return { threads: null, threadCount: null };
  }
  return {
    threads: threads.data.nodes.flatMap((node) => threadOf(node) ?? []),
    threadCount: threads.data.totalCount,
  };
}

function closesOf(raw: unknown, pr: PullRequest): GitHubClosingIssue[] | null {
  const closing = RawClosing.safeParse(raw);
  if (!closing.success) {
    return null;
  }
  const here = `${pr.owner}/${pr.repo}`.toLowerCase();
  return closing.data.nodes.flatMap((node) => {
    if (node === null) {
      return [];
    }
    const repository = otherRepository(node.repository.nameWithOwner, here);
    if (repository === undefined) {
      return [];
    }
    const parsed = GitHubClosingIssue.safeParse({
      number: node.number,
      title: node.title.slice(0, TITLE_MAX),
      url: node.url,
      repository,
    });
    return parsed.success ? [parsed.data] : [];
  });
}

function otherRepository(nameWithOwner: string, here: string): GitHubRepo | null | undefined {
  if (nameWithOwner.toLowerCase() === here) {
    return null;
  }
  const [owner, repo, ...rest] = nameWithOwner.split("/");
  const parsed = GitHubRepo.safeParse({ owner, repo });
  return parsed.success && rest.length === 0 ? parsed.data : undefined;
}

const RawStack = z.object({
  size: z.int(),
  baseRefName: z.string(),
  entries: z.object({
    nodes: z.array(
      z
        .object({
          position: z.int(),
          pullRequest: z
            .object({ number: z.int(), title: z.string(), state: z.string() })
            .nullable(),
        })
        .nullable(),
    ),
  }),
});

const STACK_LAYER_STATES: Readonly<Record<string, GitHubStackLayer["state"]>> = {
  OPEN: "open",
  MERGED: "merged",
  CLOSED: "closed",
};

function stackOf(raw: unknown, rawEntry: unknown): GitHubPullRequestStack | null {
  const stack = RawStack.safeParse(raw);
  const entry = RawStackEntry.safeParse(rawEntry);
  if (!stack.success || !entry.success) {
    return null;
  }
  const layers = stack.data.entries.nodes
    .flatMap((node) => {
      const state = STACK_LAYER_STATES[node?.pullRequest?.state ?? ""];
      if (node === null || node.pullRequest === null || state === undefined) {
        return [];
      }
      const layer = GitHubStackLayer.safeParse({
        position: node.position,
        number: node.pullRequest.number,
        title: node.pullRequest.title.slice(0, TITLE_MAX),
        state,
      });
      return layer.success ? [layer.data] : [];
    })
    .toSorted((a, b) => a.position - b.position);
  const trunk = BranchName.safeParse(stack.data.baseRefName);
  const parsed = GitHubPullRequestStack.safeParse({
    size: stack.data.size,
    trunk: trunk.success ? trunk.data : null,
    position: entry.data.position,
    layers,
  });
  return parsed.success ? parsed.data : null;
}

export async function getPullRequestActivity(
  client: GitHubClient,
  pr: PullRequest,
  auth: GitHubAuth,
  now: number,
): Promise<GitHubResult<GitHubPullRequestActivity>> {
  const answer = await runGraphql(
    client,
    auth,
    {
      document: GRAPHQL.PULL_REQUEST_ACTIVITY,
      variables: { owner: pr.owner, repo: pr.repo, number: pr.number },
    },
    RawActivity,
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
  const head = CommitSha.safeParse(pullRequest.headRefOid);
  const stack = stackOf(pullRequest.stack, pullRequest.stackEntry);
  return {
    ok: true,
    value: {
      head: head.success ? head.data : null,
      checks: checksOf(pullRequest.commits, errors),
      reviews: reviewsOf(pullRequest.latestOpinionatedReviews, pullRequest.latestReviews),
      requested: requestedOf(pullRequest.reviewRequests),
      ...threadsOf(pullRequest.reviewThreads),
      closes: closesOf(pullRequest.closingIssuesReferences, pr),
      ...(stack === null ? {} : { stack }),
    },
  };
}

export async function answerActivity(
  request: GitHubPullRequestRequest,
  authFor: () => Promise<GitHubAuth | null>,
  read: ActivityReader,
): Promise<GitHubPullRequestActivityResponse> {
  const auth = await authFor();
  if (auth === null) {
    return { ok: false, failure: { code: "noToken" } };
  }
  return read(request.pullRequest, request.fresh === true ? { auth, fresh: true } : { auth });
}

export type ActivityReadOptions = { auth: GitHubAuth; fresh?: boolean };

export type ActivityReader = (
  pr: PullRequest,
  options: ActivityReadOptions,
) => Promise<GitHubResult<GitHubPullRequestActivity>>;

export function createActivityReader(
  client: GitHubClient,
  options: MemoOptions = {},
): ActivityReader {
  const now = options.now ?? Date.now;
  const memo = createAnswerMemo<GitHubPullRequestActivity>(options);
  return (pr, { auth, fresh }) =>
    memo(memoKey(auth, pullRequestLabel(pr)), fresh === true, () =>
      getPullRequestActivity(client, pr, auth, now()),
    );
}
