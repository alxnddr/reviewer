import * as z from "zod";
import { BranchName, CommitSha } from "../../shared/git";
import {
  AvatarUrl,
  DISPLAY_NAME_MAX,
  GitHubCheck,
  GitHubChecks,
  GitHubClosingIssue,
  GitHubPullRequestStack,
  GitHubRequestedReviewer,
  GitHubReview,
  GitHubReviewThread,
  GitHubStackLayer,
  isGitHubWebUrl,
  TITLE_MAX,
  type CheckOutcome,
  type GitHubCheckCounts,
  type GitHubPullRequestActivity,
  type GitHubPullRequestActivityResponse,
  type GitHubPullRequestRequest,
  type GitHubResult,
} from "../../shared/github-ipc";
import { GitHubRepo, pullRequestLabel, type PullRequest } from "../../shared/pull-request";
import { authScope, type GitHubAuth, type GitHubClient } from "./client";
import { failureForErrors, runGraphql, type GraphqlError } from "./graphql";
import { GRAPHQL } from "./graphql-documents";

export const ACTIVITY_MEMO_MS = 60_000;

const RawActor = z
  .object({ kind: z.string().max(64), login: z.string(), avatarUrl: z.unknown().optional() })
  .nullable();

const CheckStatusState = z.enum([
  "COMPLETED",
  "IN_PROGRESS",
  "PENDING",
  "QUEUED",
  "REQUESTED",
  "WAITING",
]);
const CheckConclusionState = z.enum([
  "ACTION_REQUIRED",
  "CANCELLED",
  "FAILURE",
  "NEUTRAL",
  "SKIPPED",
  "STALE",
  "STARTUP_FAILURE",
  "SUCCESS",
  "TIMED_OUT",
]);
const CheckRunState = z.enum([
  ...CheckConclusionState.options,
  "COMPLETED",
  "IN_PROGRESS",
  "PENDING",
  "QUEUED",
  "WAITING",
]);
const StatusState = z.enum(["ERROR", "EXPECTED", "FAILURE", "PENDING", "SUCCESS"]);

const RawCheckRun = z.object({
  kind: z.literal("CheckRun"),
  name: z.string(),
  status: CheckStatusState,
  conclusion: CheckConclusionState.nullable(),
  url: z.string(),
});
const RawStatusContext = z.object({
  kind: z.literal("StatusContext"),
  context: z.string(),
  state: StatusState,
});
const RawContext = z.discriminatedUnion("kind", [RawCheckRun, RawStatusContext]);

const RawStateCount = z.object({ state: z.string(), count: z.int().nonnegative() });

const RawCommits = z.object({
  nodes: z.array(
    z
      .object({
        commit: z.object({
          statusCheckRollup: z
            .object({
              state: StatusState,
              contexts: z.object({
                checkRunCountsByState: z.array(RawStateCount).nullable(),
                statusContextCountsByState: z.array(RawStateCount).nullable(),
                nodes: z.array(z.unknown()).nullable(),
              }),
            })
            .nullable(),
        }),
      })
      .nullable(),
  ),
});

const PullRequestReviewState = z.enum([
  "APPROVED",
  "CHANGES_REQUESTED",
  "COMMENTED",
  "DISMISSED",
  "PENDING",
]);
const RawReviews = z.object({
  nodes: z.array(
    z
      .object({
        state: z.string(),
        submittedAt: z.string().nullable(),
        author: RawActor,
      })
      .nullable(),
  ),
});

const RawRequests = z.object({
  nodes: z.array(
    z
      .object({
        requestedReviewer: z
          .object({
            kind: z.string().max(64),
            login: z.string().optional(),
            name: z.string().optional(),
            avatarUrl: z.unknown().optional(),
          })
          .nullable(),
      })
      .nullable(),
  ),
});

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

function displayName(text: string | null | undefined): string | null {
  return text === null || text === undefined || text === "" || text.length > DISPLAY_NAME_MAX
    ? null
    : text;
}

function errorUnder(errors: readonly GraphqlError[], prefix: readonly string[]): boolean {
  return errors.some(
    (error) =>
      error.path.length >= prefix.length &&
      prefix.every((part, index) => error.path[index] === part),
  );
}

const PULL_REQUEST_PATH = ["repository", "pullRequest"] as const;

function checkRunOutcome(
  status: z.infer<typeof CheckStatusState>,
  conclusion: z.infer<typeof CheckConclusionState> | null,
): CheckOutcome {
  return status === "COMPLETED" ? conclusionOutcome(conclusion ?? "NEUTRAL") : "running";
}

function conclusionOutcome(conclusion: z.infer<typeof CheckConclusionState>): CheckOutcome {
  switch (conclusion) {
    case "SUCCESS":
      return "passing";
    case "ACTION_REQUIRED":
    case "CANCELLED":
    case "FAILURE":
    case "STARTUP_FAILURE":
    case "TIMED_OUT":
      return "failing";
    case "NEUTRAL":
    case "SKIPPED":
    case "STALE":
      return "skipped";
  }
}

function checkRunStateOutcome(state: z.infer<typeof CheckRunState>): CheckOutcome {
  switch (state) {
    case "IN_PROGRESS":
    case "PENDING":
    case "QUEUED":
    case "WAITING":
      return "running";
    // Completed with no conclusion: neither passed nor failed.
    case "COMPLETED":
      return "skipped";
    case "ACTION_REQUIRED":
    case "CANCELLED":
    case "FAILURE":
    case "NEUTRAL":
    case "SKIPPED":
    case "STALE":
    case "STARTUP_FAILURE":
    case "SUCCESS":
    case "TIMED_OUT":
      return conclusionOutcome(state);
  }
}

function statusOutcome(state: z.infer<typeof StatusState>): CheckOutcome {
  switch (state) {
    case "SUCCESS":
      return "passing";
    case "ERROR":
    case "FAILURE":
      return "failing";
    case "EXPECTED":
    case "PENDING":
      return "running";
  }
}

function rollupState(state: z.infer<typeof StatusState>): GitHubChecks["state"] {
  switch (state) {
    case "SUCCESS":
      return "passing";
    case "ERROR":
    case "FAILURE":
      return "failing";
    case "EXPECTED":
    case "PENDING":
      return "running";
  }
}

function checkOf(raw: unknown): GitHubCheck | null {
  const context = RawContext.safeParse(raw);
  if (!context.success) {
    return null;
  }
  const value = context.data;
  const check =
    value.kind === "CheckRun"
      ? {
          name: value.name.slice(0, DISPLAY_NAME_MAX),
          outcome: checkRunOutcome(value.status, value.conclusion),
          url: isGitHubWebUrl(value.url) ? value.url : null,
        }
      : {
          name: value.context.slice(0, DISPLAY_NAME_MAX),
          outcome: statusOutcome(value.state),
          url: null,
        };
  const parsed = GitHubCheck.safeParse(check);
  return parsed.success ? parsed.data : null;
}

function countsOf(
  runCounts: readonly z.infer<typeof RawStateCount>[] | null,
  statusCounts: readonly z.infer<typeof RawStateCount>[] | null,
  checks: readonly GitHubCheck[],
): GitHubCheckCounts {
  const counts: GitHubCheckCounts = { passing: 0, failing: 0, running: 0, skipped: 0 };
  if (runCounts === null && statusCounts === null) {
    for (const check of checks) {
      counts[check.outcome] += 1;
    }
    return counts;
  }
  for (const entry of runCounts ?? []) {
    const state = CheckRunState.safeParse(entry.state);
    if (state.success) {
      counts[checkRunStateOutcome(state.data)] += entry.count;
    }
  }
  for (const entry of statusCounts ?? []) {
    const state = StatusState.safeParse(entry.state);
    if (state.success) {
      counts[statusOutcome(state.data)] += entry.count;
    }
  }
  return counts;
}

function checksOf(raw: unknown, errors: readonly GraphqlError[]): GitHubChecks | null {
  if (errorUnder(errors, [...PULL_REQUEST_PATH, "commits"])) {
    return null;
  }
  const commits = RawCommits.safeParse(raw);
  const head = commits.success ? (commits.data.nodes[0] ?? null) : null;
  if (head === null) {
    return null;
  }
  const rollup = head.commit.statusCheckRollup;
  if (rollup === null) {
    return {
      state: "none",
      counts: { passing: 0, failing: 0, running: 0, skipped: 0 },
      checks: [],
    };
  }
  const checks = (rollup.contexts.nodes ?? []).flatMap((node) => checkOf(node) ?? []);
  const parsed = GitHubChecks.safeParse({
    state: rollupState(rollup.state),
    counts: countsOf(
      rollup.contexts.checkRunCountsByState,
      rollup.contexts.statusContextCountsByState,
      checks,
    ),
    checks,
  });
  return parsed.success ? parsed.data : null;
}

function avatarOf(raw: unknown): { avatar?: string } {
  const avatar = AvatarUrl.safeParse(raw);
  return avatar.success ? { avatar: avatar.data } : {};
}

function reviewOf(raw: z.infer<typeof RawReviews>["nodes"][number]): GitHubReview | null {
  if (raw === null) {
    return null;
  }
  const state = PullRequestReviewState.safeParse(raw.state);
  const wireState = state.success ? reviewState(state.data) : null;
  if (wireState === null) {
    return null;
  }
  const at = z.iso.datetime({ offset: true }).safeParse(raw.submittedAt);
  const parsed = GitHubReview.safeParse({
    login: displayName(raw.author?.login),
    bot: raw.author?.kind === "Bot",
    state: wireState,
    at: at.success ? at.data : null,
    ...avatarOf(raw.author?.avatarUrl),
  });
  return parsed.success ? parsed.data : null;
}

function reviewState(state: z.infer<typeof PullRequestReviewState>): GitHubReview["state"] | null {
  switch (state) {
    case "APPROVED":
      return "approved";
    case "CHANGES_REQUESTED":
      return "changesRequested";
    case "COMMENTED":
      return "commented";
    case "DISMISSED":
    case "PENDING":
      return null;
  }
}

function reviewsOf(opinionatedRaw: unknown, latestRaw: unknown): GitHubReview[] | null {
  const opinionated = RawReviews.safeParse(opinionatedRaw);
  const latest = RawReviews.safeParse(latestRaw);
  if (!opinionated.success && !latest.success) {
    return null;
  }
  const opinions = new Map<string, GitHubReview>();
  for (const review of opinionated.success ? opinionated.data.nodes.map(reviewOf) : []) {
    if (review !== null && review.login !== null && review.state !== "commented") {
      opinions.set(review.login.toLowerCase(), review);
    }
  }
  const reviews: GitHubReview[] = [];
  for (const review of latest.success ? latest.data.nodes.map(reviewOf) : []) {
    if (review === null) {
      continue;
    }
    const key = review.login?.toLowerCase() ?? null;
    const opinion = key === null ? undefined : opinions.get(key);
    reviews.push(opinion ?? review);
    if (key !== null) {
      opinions.delete(key);
    }
  }
  return [...reviews, ...opinions.values()];
}

function requestedOf(raw: unknown): GitHubRequestedReviewer[] | null {
  const requests = RawRequests.safeParse(raw);
  if (!requests.success) {
    return null;
  }
  return requests.data.nodes.flatMap((node) => {
    const reviewer = node?.requestedReviewer ?? null;
    const kind = reviewer === null ? null : requestedKind(reviewer.kind);
    if (reviewer === null || kind === null) {
      return [];
    }
    const parsed = GitHubRequestedReviewer.safeParse({
      kind,
      name: displayName(kind === "team" ? reviewer.name : reviewer.login),
      ...avatarOf(reviewer.avatarUrl),
    });
    return parsed.success ? [parsed.data] : [];
  });
}

function requestedKind(typename: string): GitHubRequestedReviewer["kind"] | null {
  switch (typename) {
    case "User":
    case "Mannequin":
      return "user";
    case "Bot":
      return "bot";
    case "Team":
    case "EnterpriseTeam":
      return "team";
    default:
      return null;
  }
}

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
const RawStackEntry = z.object({ position: z.int() });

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
    GRAPHQL.PULL_REQUEST_ACTIVITY,
    { owner: pr.owner, repo: pr.repo, number: pr.number },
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
  options: { now?: () => number; memoMs?: number } = {},
): ActivityReader {
  const now = options.now ?? Date.now;
  const memoMs = options.memoMs ?? ACTIVITY_MEMO_MS;
  const answers = new Map<
    string,
    { at: number; answer: Promise<GitHubResult<GitHubPullRequestActivity>> }
  >();
  return (pr, read) => {
    const key = `${authScope(read.auth)}|${pullRequestLabel(pr).toLowerCase()}`;
    const kept = answers.get(key);
    if (read.fresh !== true && kept !== undefined && now() - kept.at < memoMs) {
      return kept.answer;
    }
    const answer = getPullRequestActivity(client, pr, read.auth, now()).then((result) => {
      if (!result.ok && answers.get(key)?.answer === answer) {
        answers.delete(key);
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
}
