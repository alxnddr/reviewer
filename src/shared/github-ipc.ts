import * as z from "zod";
import { BranchName, CommitSha } from "./git";
import { GitHubOwner, GitHubPullRequest, GitHubRepo, PullRequest } from "./pull-request";
import { ReviewSide } from "./review";

// The wire contracts for what main asks GitHub's API on the reader's behalf (`main/github/`):
// the pull requests waiting on the reader's review (`next-features.md`, B5), one pull request's
// title, state, author and branches (B3's prefill, and the open review's identity block), how its
// head now relates to the commit a review read (the overview's "moved" line), whether GitHub's
// own diff of a pull request carries each comment's lines (B4), and what is happening on a pull
// request — checks, reviewers, threads, the issues it closes — for the overview of a review of
// it, and the reader's review queue — the open pull requests they are a reviewer on, and where
// their own review of each stands. Each is asked as whoever `main/github/connection.ts` picks — a
// token the reader pasted for the pull request's owner, the reader's own `gh`, or nobody — which
// decides whether a private repository answers and which limit applies; nothing here changes
// shape for it except `rateLimited.scope`, the activity, which is not asked of nobody, and the
// queue, which only the reader's `gh` asks.
//
// **The renderer never talks to GitHub.** It names a login or a pull request, main builds the
// URL against an allowlist of exactly `https://api.github.com`, and what crosses back is the
// parsed answer or a code. No response here carries a header or a GitHub error text, and the one
// kind of URL GitHub chose that crosses is a page on github.com itself (`GitHubWebUrl`, the
// activity's links) — which is also what keeps a credential out of every one of them once there
// is one (`main/github/client.ts` states the rule).

/** Why a question to GitHub got no usable answer. Codes, with the sentences composed in the
 * renderer (`lib/github-failure-message.ts`, closed by `assertNever`), so Layer C's posting
 * failures — an expired token, a line outside the diff — are new arms there and here, and a
 * compile error at every place that has to say something about them.
 *
 * - `rateLimited`: the limit `scope` counts against is spent. `resetAt` is when it refills, in
 *   epoch milliseconds on *this* machine's clock — GitHub's `x-ratelimit-reset` (or
 *   `retry-after`, for a secondary limit) translated through its `Date` header and clamped to an
 *   hour (`main/github/client.ts`'s `resetAtFrom`). `scope` is which kind of limit it is:
 *   `anonymous` (per network address) or `token` (a signed-in caller's: a pasted token or the
 *   reader's `gh`, `client.ts`'s `authKind`); a closed
 *   switch in the renderer gives each its own sentence — "without a sign-in" is wrong for a
 *   token. Never *which* token: the wire carries the kind, main keeps the key. Main also stops
 *   asking until then, so a Refresh pressed in the meantime costs nothing.
 * - `notFound`: no such repository or pull request *visible to whoever asked* — which is what a
 *   private repository looks like to an unauthenticated call, and to a token not granted it, so
 *   the copy never claims the pull request does not exist.
 * - `unauthorized` / `forbidden`: 401 / a 403 that is not a rate limit.
 * - `unprocessable`: 422 — the search names a user GitHub does not know.
 * - `tooLarge`: past the response cap main reads up to, or GitHub's own "diff too large" (406).
 * - `unavailable`: GitHub answered 5xx.
 * - `timeout` / `network`: no answer in time / no answer at all (offline, DNS, TLS, a proxy).
 * - `badResponse`: an answer that is not what the API documents — an unexpected status, a
 *   redirect off the allowlist, or (with `status: null`) a body that is not the documented
 *   type or does not parse against its schema.
 * - `unexpected`: not GitHub's doing — a throw in main, or the IPC call itself failing in the
 *   renderer. Logged where it happened; the reader is told it failed and to try again. */
export const GitHubFailure = z.discriminatedUnion("code", [
  z.object({
    code: z.literal("rateLimited"),
    resetAt: z.int().nonnegative(),
    scope: z.enum(["anonymous", "token"]),
  }),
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

/** Every answer of these channels: the value, or a typed failure — never a rejected promise. */
export function GitHubResultOf<Value extends z.ZodType>(value: Value) {
  return z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value }),
    z.object({ ok: z.literal(false), failure: GitHubFailure }),
  ]);
}

/** A title as the dialog shows it. GitHub caps a pull request's title at 256 characters; the
 * wire takes four times that so a longer one is truncated in main (`main/github/rest.ts`)
 * rather than failing the whole answer here. */
export const TITLE_MAX = 1024;

// --- B5: the inbox -------------------------------------------------------------------------

/** The inbox's request: the login the reader typed into Settings, when they typed one. Main asks
 * as the reader through their `gh` when it is signed in and needs no login then
 * (`main/github/connection.ts`'s `inboxAsk`); without `gh` it searches by this login. Validated
 * again here — main writes it into a search query, and the schema's charset (letters, digits,
 * `-`, `_`) is what makes it one token there that cannot add a qualifier of its own. */
export const GitHubInboxRequest = z.object({ login: GitHubOwner.optional() });
export type GitHubInboxRequest = z.infer<typeof GitHubInboxRequest>;

/** One open pull request that requests the reader's review. `pullRequest` is read back out of
 * the result's own address with the parser a paste goes through (`parsePullRequestArg`), so a
 * row picked from the list and a pasted URL are the same value. `author` is a display string,
 * not a `GitHubOwner`: an app's login (`dependabot[bot]`) is outside the user charset. */
export const GitHubInboxItem = z.object({
  pullRequest: GitHubPullRequest,
  title: z.string().max(TITLE_MAX),
  author: z.string().max(128).nullable(),
  /** GitHub's `updated_at`. */
  updatedAt: z.iso.datetime(),
  draft: z.boolean(),
});
export type GitHubInboxItem = z.infer<typeof GitHubInboxItem>;

/** The search's answer: newest first, at most one page. `total` is GitHub's count of matches,
 * which can exceed the rows; `incomplete` is GitHub saying the search timed out on its side and
 * the rows may be missing some. */
export const GitHubInbox = z.object({
  items: z.array(GitHubInboxItem),
  total: z.int().nonnegative(),
  incomplete: z.boolean(),
});
export type GitHubInbox = z.infer<typeof GitHubInbox>;

/** Why the inbox has no list: every `GitHubFailure`, plus `noLogin` — `gh` is not signed in and
 * no username is in Settings, so there is nobody whose review requests main could ask for. */
export const GitHubInboxFailure = z.discriminatedUnion("code", [
  ...GitHubFailure.options,
  z.object({ code: z.literal("noLogin") }),
]);
export type GitHubInboxFailure = z.infer<typeof GitHubInboxFailure>;

export const GitHubInboxResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: GitHubInbox }),
  z.object({ ok: z.literal(false), failure: GitHubInboxFailure }),
]);
export type GitHubInboxResponse =
  | { ok: true; value: GitHubInbox }
  | { ok: false; failure: GitHubInboxFailure };

// --- B3's prefill: one pull request ---------------------------------------------------------

export const GitHubPullRequestRequest = z.object({
  pullRequest: PullRequest,
  /** Ask GitHub now rather than take main's minute-long memo (`main/github/rest.ts`) — for a
   * reader who just signed in, when the remembered answer is the one GitHub gave a stranger. */
  fresh: z.boolean().optional(),
});
export type GitHubPullRequestRequest = z.infer<typeof GitHubPullRequestRequest>;

/** The most of a pull request's description that crosses: about four screens of prose. GitHub
 * takes 65,536 characters; past this cap main cuts it, and the rest is on GitHub's own page. */
export const PULL_REQUEST_BODY_MAX = 8192;

/** A login or a branch name as the window shows it. Display strings, not `GitHubOwner` or
 * `BranchName`: an app's login (`dependabot[bot]`) is outside the user charset, and a head
 * branch is never handed to git, only read. Bounded so a hand-built answer cannot grow a line
 * without limit. */
export const DISPLAY_NAME_MAX = 256;
const DisplayName = z.string().min(1).max(DISPLAY_NAME_MAX);

/** A pull request as the API describes it, cut to what the app uses — one answer for the dialog's
 * lookup and for the open review's identity block (`stores/pull-request-facts.ts`).
 *
 * - `state` folds GitHub's `state` and `merged` into the three a person tells apart; a closed or
 *   merged pull request is still reviewable, and the window only says which it is.
 * - `base` is null when GitHub's branch name is not one this app's git would accept as a branch
 *   (`BranchName`) — then the dialog keeps the local guess rather than prefilling a name the
 *   fetch would refuse. `headRef` is only shown, so it is any name GitHub gives, or null.
 * - `headOwner` is the account the head branch lives under when that is not the base
 *   repository's owner — a fork — and null otherwise, so `sam:ws-queue` is said only when it
 *   tells the reader something.
 * - `author` is null for an account GitHub has since deleted ("ghost").
 * - `closedAt` / `mergedAt` are GitHub's times, null while it is open or not merged.
 * - `body` is the description, cut at `PULL_REQUEST_BODY_MAX`; empty when there is none. */
export const GitHubPullRequestInfo = z.object({
  title: z.string().max(TITLE_MAX),
  state: z.enum(["open", "closed", "merged"]),
  draft: z.boolean(),
  base: BranchName.nullable(),
  head: CommitSha,
  author: DisplayName.nullable(),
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

// --- the pull request over time: its head against the reviewed commit -----------------------

/** How two commits of a pull request relate, as GitHub's compare answers it: the reviewed commit
 * (`base`) against the pull request's head now (`head`). Asked only when the two differ, so the
 * overview can say whether the pull request gained commits or was rewritten. */
export const GitHubCompareRequest = z.object({
  pullRequest: PullRequest,
  base: CommitSha,
  head: CommitSha,
});
export type GitHubCompareRequest = z.infer<typeof GitHubCompareRequest>;

/** GitHub's word for it, and its two counts. `ahead` with `aheadBy` is commits added on top of
 * the reviewed one; `behind` and `diverged` are a head that no longer contains it — a rebase, a
 * force-push, a reset; `identical` is the same commit. */
export const GitHubComparison = z.object({
  status: z.enum(["ahead", "behind", "diverged", "identical"]),
  aheadBy: z.int().nonnegative(),
  behindBy: z.int().nonnegative(),
});
export type GitHubComparison = z.infer<typeof GitHubComparison>;

export const GitHubCompareResponse = GitHubResultOf(GitHubComparison);
export type GitHubCompareResponse = GitHubResult<GitHubComparison>;

// --- B4: GitHub's diff against the review's anchors -----------------------------------------

/** The most anchors one check carries — far past any review a person reads, and a bound on
 * what main parses off the wire. */
export const DIFF_CHECK_MAX_ANCHORS = 5000;

/** A comment's anchor, named by the comment's id so the answer can say which comments it is
 * about. The anchor's own fields, with `ReviewAnchor`'s bounds — the anchors come from comments
 * that already passed it, so a looser bound here would only be a second rule to keep in step. */
export const DiffCheckAnchor = z.object({
  id: z.string().min(1).max(64),
  file: z.string().min(1),
  side: ReviewSide,
  startLine: z.int().positive(),
  endLine: z.int().positive(),
});
export type DiffCheckAnchor = z.infer<typeof DiffCheckAnchor>;

/** Check a review's anchors against GitHub's diff of its pull request — only meaningful at the
 * commit the review read, so `reviewedHead` is required: a review that predates the field is
 * never checked. */
export const GitHubDiffCheckRequest = z.object({
  pullRequest: PullRequest,
  reviewedHead: CommitSha,
  anchors: z.array(DiffCheckAnchor).max(DIFF_CHECK_MAX_ANCHORS),
  /** Read the pull request's head from GitHub now, not from main's minute-long memo — for the
   * check right after a fetch, when a remembered head would hide that it moved. */
  fresh: z.boolean().optional(),
});
export type GitHubDiffCheckRequest = z.infer<typeof GitHubDiffCheckRequest>;

/** What the check found:
 *
 * - `moved`: GitHub's head of the pull request is not `reviewedHead`. Nothing was compared —
 *   GitHub's diff at another commit says nothing about the reviewed lines — and the head is the
 *   strongest drift signal the app has (`lib/github-links.ts`'s `prHeadDrift`).
 * - `compared`: the heads agree, and `outside` names the anchors GitHub's diff does not carry
 *   in one hunk — the comments GitHub would not take as a line comment (`shared/diff/
 *   remote-diff.ts` decides it). */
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

// --- what is happening on a pull request ----------------------------------------------------

/** Who the overview tells "is CI red, who reviewed, what is still open" for: one GraphQL query
 * (`main/github/activity.ts`), so only with a sign-in — GitHub's GraphQL refuses anonymous
 * calls. The request is `GitHubPullRequestRequest`'s.
 *
 * **Each part stands alone.** GitHub can withhold one part and answer the rest: a fine-grained
 * token without access to checks gets the reviewers and threads and no checks. So every part is
 * nullable on its own — null is "GitHub did not say", which the window draws as nothing — and
 * main maps a part that does not parse to null rather than failing the answer.
 *
 * **Bounded, and links only to github.com.** Every list has a cap (the query's own, below), every
 * string a bound, and every URL is `https://github.com/…` (`GitHubWebUrl`), checked in main
 * before it crosses: a check run's page, a thread's first comment, an issue. A check's page on
 * another site (a CI provider's) is dropped, and the window links the pull request's checks page
 * instead. */

/** The caps the query asks with (`main/github/graphql-documents.ts`'s `PULL_REQUEST_ACTIVITY`). */
export const ACTIVITY_CHECKS_MAX = 100;
export const ACTIVITY_REVIEWS_MAX = 100;
export const ACTIVITY_REQUESTED_MAX = 50;
export const ACTIVITY_THREADS_MAX = 100;
export const ACTIVITY_CLOSES_MAX = 10;

/** The longest path a thread may name: past any path git would write. */
export const THREAD_PATH_MAX = 4096;
const URL_MAX = 2048;

/** Whether `text` is a page on github.com itself: https, that host, the default port, no
 * userinfo. What a link the window draws from GitHub's answer may point at. */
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

/** How one check or status stands: done and fine, done and failed (cancelled and timed out
 * included, as GitHub's own rollup counts them), not done yet, or done and neither (skipped,
 * neutral, stale). */
export const CheckOutcome = z.enum(["passing", "failing", "running", "skipped"]);
export type CheckOutcome = z.infer<typeof CheckOutcome>;

/** One check run or commit status. `url` is the check run's page on github.com; a commit status
 * has none there. */
export const GitHubCheck = z.object({
  name: DisplayName,
  outcome: CheckOutcome,
  url: GitHubWebUrl.nullable(),
});
export type GitHubCheck = z.infer<typeof GitHubCheck>;

/** How many checks stand each way: GitHub's own counts over every check, not only the ones
 * named in `checks`. */
export const GitHubCheckCounts = z.object({
  passing: z.int().nonnegative(),
  failing: z.int().nonnegative(),
  running: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
});
export type GitHubCheckCounts = z.infer<typeof GitHubCheckCounts>;

/** The checks on the commit GitHub has as the pull request's head. `state` is GitHub's rollup —
 * `none` when the commit has no checks at all — and `checks` names the first
 * `ACTIVITY_CHECKS_MAX` of them. */
export const GitHubChecks = z.object({
  state: z.enum(["passing", "failing", "running", "none"]),
  counts: GitHubCheckCounts,
  checks: z.array(GitHubCheck).max(ACTIVITY_CHECKS_MAX),
});
export type GitHubChecks = z.infer<typeof GitHubChecks>;

/** A reviewer's standing review: their last approval or request for changes, else their last
 * review of any kind. `login` is null for an account GitHub has since deleted; `bot` is an app
 * (`coderabbitai`), whose login GraphQL spells without `[bot]`. `at` is when it was submitted. */
export const GitHubReview = z.object({
  login: DisplayName.nullable(),
  bot: z.boolean(),
  state: z.enum(["approved", "changesRequested", "commented"]),
  at: z.iso.datetime({ offset: true }).nullable(),
});
export type GitHubReview = z.infer<typeof GitHubReview>;

/** Someone whose review is still asked for: a person or an app by login, or a team by name. */
export const GitHubRequestedReviewer = z.object({
  kind: z.enum(["user", "bot", "team"]),
  name: DisplayName,
});
export type GitHubRequestedReviewer = z.infer<typeof GitHubRequestedReviewer>;

/** A thread's lines, first to last, on its side of the diff. */
export const ThreadLines = z.object({ start: z.int().positive(), end: z.int().positive() });
export type ThreadLines = z.infer<typeof ThreadLines>;

/** Where a thread was written: the commit its first comment was made on, and its lines there. */
export const ThreadOrigin = z.object({ commit: CommitSha, lines: ThreadLines });
export type ThreadOrigin = z.infer<typeof ThreadOrigin>;

/** One review thread on the pull request's diff.
 *
 * - `lines` are numbered against the head GitHub has now (`GitHubPullRequestActivity.head`), and
 *   null for a thread on a whole file or one whose lines GitHub can no longer place (outdated).
 * - `original` is where its first comment was written, null when GitHub did not say.
 * - `author` is the first comment's, null for a deleted account; `url` that comment's page. */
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

/** An issue the pull request will close when it merges. `repository` is set only when the issue
 * is in another repository than the pull request's. */
export const GitHubClosingIssue = z.object({
  number: z.int().positive(),
  title: z.string().max(TITLE_MAX),
  url: GitHubWebUrl,
  repository: GitHubRepo.nullable(),
});
export type GitHubClosingIssue = z.infer<typeof GitHubClosingIssue>;

/** What is happening on a pull request (see the section's header). `head` is the commit GitHub
 * has as its head now, which the checks are for and the threads' `lines` are numbered against;
 * `threadCount` is GitHub's count of every thread, of which `threads` holds the first
 * `ACTIVITY_THREADS_MAX`. */
export const GitHubPullRequestActivity = z.object({
  head: CommitSha.nullable(),
  checks: GitHubChecks.nullable(),
  reviews: z.array(GitHubReview).max(ACTIVITY_REVIEWS_MAX).nullable(),
  requested: z.array(GitHubRequestedReviewer).max(ACTIVITY_REQUESTED_MAX).nullable(),
  threads: z.array(GitHubReviewThread).max(ACTIVITY_THREADS_MAX).nullable(),
  threadCount: z.int().nonnegative().nullable(),
  closes: z.array(GitHubClosingIssue).max(ACTIVITY_CLOSES_MAX).nullable(),
});
export type GitHubPullRequestActivity = z.infer<typeof GitHubPullRequestActivity>;

/** Why there is no activity: every `GitHubFailure`, plus `noToken` — main holds no credential
 * that covers the pull request's owner, so it did not ask (GitHub's GraphQL answers nobody
 * anonymously). The same code, and the same meaning, as posting's (`github-posting.ts`). */
export const GitHubActivityFailure = z.discriminatedUnion("code", [
  ...GitHubFailure.options,
  z.object({ code: z.literal("noToken") }),
]);
export type GitHubActivityFailure = z.infer<typeof GitHubActivityFailure>;

export const GitHubPullRequestActivityResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: GitHubPullRequestActivity }),
  z.object({ ok: z.literal(false), failure: GitHubActivityFailure }),
]);
export type GitHubPullRequestActivityResponse =
  | { ok: true; value: GitHubPullRequestActivity }
  | { ok: false; failure: GitHubActivityFailure };

// --- the review queue ------------------------------------------------------------------------

/** The queue's request. `fresh` asks GitHub now rather than take main's minute-long memo
 * (`main/github/queue.ts`), for a Refresh the reader pressed — the same word, and the same
 * meaning, as the pull request and activity reads'. Whose queue it is is not a field: only the
 * reader's `gh` asks it, as the login it is signed in as. */
export const GitHubQueueRequest = z.object({ fresh: z.boolean().optional() });
export type GitHubQueueRequest = z.infer<typeof GitHubQueueRequest>;

/** The reader's own latest review of a pull request: how it came out, when, and the commit it was
 * made on. A pending review is not one yet — the author cannot see it — so it is never here.
 * `at` and `commit` are null only when GitHub gives none, which its schema allows for both; why
 * it would for a submitted review is not documented. */
export const GitHubQueueMine = z.object({
  state: z.enum(["approved", "changesRequested", "commented", "dismissed"]),
  at: z.iso.datetime({ offset: true }).nullable(),
  commit: CommitSha.nullable(),
});
export type GitHubQueueMine = z.infer<typeof GitHubQueueMine>;

/** One open pull request the reader is involved in as a reviewer, and where the reader stands on
 * it. `pullRequest` is read out of the result's own address by the parser a paste goes through,
 * as the inbox's is. `updatedAt` is GitHub's: any activity moves it, not only a push. `base` is
 * the base branch, null when it is not a name this app's git would take (`GitHubPullRequestInfo`
 * says why); `head` is the commit GitHub has as the head now. `requested` is whether a request
 * for the reader's review is open now; `mine` the reader's latest submitted review, or null for
 * none. `author` is null for an account GitHub has since deleted. */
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
});
export type GitHubQueueItem = z.infer<typeof GitHubQueueItem>;

/** The most rows the queue holds: one page of the search, the most recently updated first. */
export const QUEUE_ITEMS_MAX = 50;

/** The search's answer: at most one page, newest activity first. `total` is GitHub's count of
 * matches, which can exceed the rows. */
export const GitHubQueue = z.object({
  items: z.array(GitHubQueueItem).max(QUEUE_ITEMS_MAX),
  total: z.int().nonnegative(),
});
export type GitHubQueue = z.infer<typeof GitHubQueue>;

/** Why there is no queue: every `GitHubFailure`, plus `noToken` — the reader's `gh` is not
 * signed in (or not used, or the run is exposed), so there is nobody whose queue main could ask
 * for, and it did not ask. The activity's code, in the activity's meaning: GitHub's GraphQL
 * answers nobody anonymously. */
export const GitHubQueueFailure = z.discriminatedUnion("code", [
  ...GitHubFailure.options,
  z.object({ code: z.literal("noToken") }),
]);
export type GitHubQueueFailure = z.infer<typeof GitHubQueueFailure>;

export const GitHubQueueResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: GitHubQueue }),
  z.object({ ok: z.literal(false), failure: GitHubQueueFailure }),
]);
export type GitHubQueueResponse =
  | { ok: true; value: GitHubQueue }
  | { ok: false; failure: GitHubQueueFailure };
