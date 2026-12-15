import * as z from "zod";
import { BranchName, CommitSha } from "./git";
import { ArchivedAt, ReviewRequestId } from "./archive";
import { GitHubPullRequest, GitHubRepo, PullRequest } from "./pull-request";
import { ReviewSide } from "./review";

export const GitHubFailure = z.discriminatedUnion("code", [
  z.object({ code: z.literal("noToken") }),
  z.object({ code: z.literal("rateLimited"), resetAt: z.int().nonnegative() }),
  z.object({ code: z.literal("notFound") }),
  z.object({ code: z.literal("unauthorized") }),
  z.object({ code: z.literal("forbidden") }),
  z.object({ code: z.literal("unprocessable") }),
  z.object({ code: z.literal("tooLarge") }),
  z.object({ code: z.literal("unavailable"), status: z.int() }),
  z.object({ code: z.literal("timeout") }),
  z.object({ code: z.literal("network") }),
  z.object({ code: z.literal("badResponse"), status: z.int().nullable() }),
  z.object({ code: z.literal("unexpected") }),
]);
export type GitHubFailure = z.infer<typeof GitHubFailure>;

export type GitHubResult<T> = { ok: true; value: T } | { ok: false; failure: GitHubFailure };

export function GitHubResultOf<Value extends z.ZodType>(value: Value) {
  return z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value }),
    z.object({ ok: z.literal(false), failure: GitHubFailure }),
  ]);
}

export const TITLE_MAX = 1024;

export const GitHubPullRequestRequest = z.object({
  pullRequest: PullRequest,
  fresh: z.boolean().optional(),
});
export type GitHubPullRequestRequest = z.infer<typeof GitHubPullRequestRequest>;

export const PULL_REQUEST_BODY_MAX = 8192;

export const DISPLAY_NAME_MAX = 256;
const DisplayName = z.string().min(1).max(DISPLAY_NAME_MAX);

// Must match img-src in src/renderer/index.html.
export const AVATAR_ORIGIN = "https://avatars.githubusercontent.com";

export const AvatarUrl = z
  .string()
  .max(2048)
  .refine((url) => url.startsWith(`${AVATAR_ORIGIN}/`), { error: "Not a GitHub avatar" });

export const GitHubPullRequestInfo = z.object({
  title: z.string().max(TITLE_MAX),
  state: z.enum(["open", "closed", "merged"]),
  draft: z.boolean(),
  base: BranchName.nullable(),
  baseIsDefault: z.boolean(),
  head: CommitSha,
  author: DisplayName.nullable(),
  authorAvatar: AvatarUrl.optional(),
  headRef: DisplayName.nullable(),
  headOwner: DisplayName.nullable(),
  closedAt: z.iso.datetime({ offset: true }).nullable(),
  mergedAt: z.iso.datetime({ offset: true }).nullable(),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
  changedFiles: z.int().nonnegative(),
  body: z.string().max(PULL_REQUEST_BODY_MAX),
});
export type GitHubPullRequestInfo = z.infer<typeof GitHubPullRequestInfo>;

export const GitHubPullRequestResponse = GitHubResultOf(GitHubPullRequestInfo);
export type GitHubPullRequestResponse = GitHubResult<GitHubPullRequestInfo>;

export const GitHubCompareRequest = z.object({
  pullRequest: PullRequest,
  base: CommitSha,
  head: CommitSha,
});
export type GitHubCompareRequest = z.infer<typeof GitHubCompareRequest>;

export const GitHubComparison = z.object({
  status: z.enum(["ahead", "behind", "diverged", "identical"]),
  aheadBy: z.int().nonnegative(),
  behindBy: z.int().nonnegative(),
});
export type GitHubComparison = z.infer<typeof GitHubComparison>;

export const GitHubCompareResponse = GitHubResultOf(GitHubComparison);
export type GitHubCompareResponse = GitHubResult<GitHubComparison>;

export const DIFF_CHECK_MAX_ANCHORS = 5000;

export const DiffCheckAnchor = z.object({
  id: z.string().min(1).max(64),
  file: z.string().min(1),
  side: ReviewSide,
  startLine: z.int().positive(),
  endLine: z.int().positive(),
});
export type DiffCheckAnchor = z.infer<typeof DiffCheckAnchor>;

export const GitHubDiffCheckRequest = z.object({
  pullRequest: PullRequest,
  reviewedHead: CommitSha,
  anchors: z.array(DiffCheckAnchor).max(DIFF_CHECK_MAX_ANCHORS),
  fresh: z.boolean().optional(),
});
export type GitHubDiffCheckRequest = z.infer<typeof GitHubDiffCheckRequest>;

export const GitHubDiffCheck = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("moved"), head: CommitSha }),
  z.object({
    kind: z.literal("compared"),
    head: CommitSha,
    outside: z.array(z.string().max(64)).max(DIFF_CHECK_MAX_ANCHORS),
  }),
]);
export type GitHubDiffCheck = z.infer<typeof GitHubDiffCheck>;

export const GitHubDiffCheckResponse = GitHubResultOf(GitHubDiffCheck);
export type GitHubDiffCheckResponse = GitHubResult<GitHubDiffCheck>;

export const ACTIVITY_CHECKS_MAX = 100;
export const ACTIVITY_REVIEWS_MAX = 100;
export const ACTIVITY_REQUESTED_MAX = 50;
export const ACTIVITY_THREADS_MAX = 100;
export const ACTIVITY_CLOSES_MAX = 10;

export const THREAD_PATH_MAX = 4096;
const URL_MAX = 2048;

export function isGitHubWebUrl(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.hostname === "github.com" &&
    url.port === "" &&
    url.username === "" &&
    url.password === ""
  );
}

export const GitHubWebUrl = z.string().max(URL_MAX).refine(isGitHubWebUrl);

export const CheckOutcome = z.enum(["passing", "failing", "running", "skipped"]);
export type CheckOutcome = z.infer<typeof CheckOutcome>;

export const GitHubCheck = z.object({
  name: DisplayName,
  outcome: CheckOutcome,
  url: GitHubWebUrl.nullable(),
});
export type GitHubCheck = z.infer<typeof GitHubCheck>;

export const GitHubCheckCounts = z.object({
  passing: z.int().nonnegative(),
  failing: z.int().nonnegative(),
  running: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
});
export type GitHubCheckCounts = z.infer<typeof GitHubCheckCounts>;

export const GitHubChecks = z.object({
  state: z.enum(["passing", "failing", "running", "none"]),
  counts: GitHubCheckCounts,
  checks: z.array(GitHubCheck).max(ACTIVITY_CHECKS_MAX),
});
export type GitHubChecks = z.infer<typeof GitHubChecks>;

export const GitHubReview = z.object({
  login: DisplayName.nullable(),
  bot: z.boolean(),
  state: z.enum(["approved", "changesRequested", "commented"]),
  at: z.iso.datetime({ offset: true }).nullable(),
  avatar: AvatarUrl.optional(),
});
export type GitHubReview = z.infer<typeof GitHubReview>;

export const GitHubRequestedReviewer = z.object({
  kind: z.enum(["user", "bot", "team"]),
  name: DisplayName,
  avatar: AvatarUrl.optional(),
});
export type GitHubRequestedReviewer = z.infer<typeof GitHubRequestedReviewer>;

export const ThreadLines = z.object({ start: z.int().positive(), end: z.int().positive() });
export type ThreadLines = z.infer<typeof ThreadLines>;

export const ThreadOrigin = z.object({ commit: CommitSha, lines: ThreadLines });
export type ThreadOrigin = z.infer<typeof ThreadOrigin>;

export const GitHubReviewThread = z.object({
  path: z.string().min(1).max(THREAD_PATH_MAX),
  side: z.enum(["LEFT", "RIGHT"]),
  resolved: z.boolean(),
  outdated: z.boolean(),
  lines: ThreadLines.nullable(),
  original: ThreadOrigin.nullable(),
  author: DisplayName.nullable(),
  bot: z.boolean(),
  url: GitHubWebUrl.nullable(),
});
export type GitHubReviewThread = z.infer<typeof GitHubReviewThread>;

export const GitHubClosingIssue = z.object({
  number: z.int().positive(),
  title: z.string().max(TITLE_MAX),
  url: GitHubWebUrl,
  repository: GitHubRepo.nullable(),
});
export type GitHubClosingIssue = z.infer<typeof GitHubClosingIssue>;

export const ACTIVITY_STACK_LAYERS_MAX = 50;

export const GitHubStackLayer = z.object({
  position: z.int().positive(),
  number: z.int().positive(),
  title: z.string().max(TITLE_MAX),
  state: z.enum(["open", "merged", "closed"]),
});
export type GitHubStackLayer = z.infer<typeof GitHubStackLayer>;

export const GitHubPullRequestStack = z.object({
  size: z.int().positive(),
  trunk: BranchName.nullable(),
  position: z.int().positive(),
  layers: z.array(GitHubStackLayer).max(ACTIVITY_STACK_LAYERS_MAX),
});
export type GitHubPullRequestStack = z.infer<typeof GitHubPullRequestStack>;

export const GitHubPullRequestActivity = z.object({
  head: CommitSha.nullable(),
  checks: GitHubChecks.nullable(),
  reviews: z.array(GitHubReview).max(ACTIVITY_REVIEWS_MAX).nullable(),
  requested: z.array(GitHubRequestedReviewer).max(ACTIVITY_REQUESTED_MAX).nullable(),
  threads: z.array(GitHubReviewThread).max(ACTIVITY_THREADS_MAX).nullable(),
  threadCount: z.int().nonnegative().nullable(),
  closes: z.array(GitHubClosingIssue).max(ACTIVITY_CLOSES_MAX).nullable(),
  stack: GitHubPullRequestStack.nullable().optional(),
});
export type GitHubPullRequestActivity = z.infer<typeof GitHubPullRequestActivity>;

export const GitHubPullRequestActivityResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: GitHubPullRequestActivity }),
  z.object({ ok: z.literal(false), failure: GitHubFailure }),
]);
export type GitHubPullRequestActivityResponse =
  | { ok: true; value: GitHubPullRequestActivity }
  | { ok: false; failure: GitHubFailure };

export const GitHubQueueRequest = z.object({ fresh: z.boolean().optional() });
export type GitHubQueueRequest = z.infer<typeof GitHubQueueRequest>;

export const GitHubQueueMine = z.object({
  state: z.enum(["approved", "changesRequested", "commented", "dismissed"]),
  at: z.iso.datetime({ offset: true }).nullable(),
  commit: CommitSha.nullable(),
});
export type GitHubQueueMine = z.infer<typeof GitHubQueueMine>;

export const GitHubQueueStack = z.object({
  number: z.int().positive(),
  size: z.int().positive(),
  trunk: BranchName.nullable(),
  position: z.int().positive(),
});
export type GitHubQueueStack = z.infer<typeof GitHubQueueStack>;

export const QUEUE_TEAMS_MAX = 20;

export const GitHubQueueItem = z.object({
  pullRequest: GitHubPullRequest,
  title: z.string().max(TITLE_MAX),
  author: DisplayName.nullable(),
  draft: z.boolean(),
  updatedAt: z.iso.datetime({ offset: true }),
  base: BranchName.nullable(),
  head: CommitSha,
  requested: z.boolean(),
  mine: GitHubQueueMine.nullable(),
  stack: GitHubQueueStack.nullable().optional(),
  avatar: AvatarUrl.optional(),
  request: ReviewRequestId.optional(),
  archivedAt: ArchivedAt.optional(),
  changedLines: z.int().nonnegative().optional(),
  teams: z.array(z.string().min(1).max(DISPLAY_NAME_MAX)).max(QUEUE_TEAMS_MAX).optional(),
});
export type GitHubQueueItem = z.infer<typeof GitHubQueueItem>;

export const QUEUE_ITEMS_MAX = 50;

export const GitHubQueue = z.object({
  items: z.array(GitHubQueueItem).max(QUEUE_ITEMS_MAX),
  total: z.int().nonnegative(),
});
export type GitHubQueue = z.infer<typeof GitHubQueue>;

export type GitHubQueueFailure = GitHubFailure;

export const GitHubQueueResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: GitHubQueue }),
  z.object({ ok: z.literal(false), failure: GitHubFailure }),
]);
export type GitHubQueueResponse =
  | { ok: true; value: GitHubQueue }
  | { ok: false; failure: GitHubFailure };
