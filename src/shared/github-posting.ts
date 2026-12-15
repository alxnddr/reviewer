import * as z from "zod";
import { fnv1a } from "./fingerprint";
import { CommitSha } from "./git";
import { GitHubFailure } from "./github-ipc";
import { GitHubOwner, PullRequest } from "./pull-request";

// Layer C's wire and disk contracts: how main reaches GitHub, as the window may know it, posting a
// review's comments to its pull request as *pending* review comments, and the record of what was
// posted. Main does every step (`main/github/posting.ts`); the renderer names a session and comment
// ids and draws what comes back.
//
// **Posting names comments, never text.** `github:post-comments` carries comment ids and a digest
// of the postable text the reader was looking at — never a body. Main builds every body itself
// from the session it persists (`shared/postable-comment.ts`, the function Copy uses), so what is
// posted is what the app holds, not what a message claimed; the digest is how main proves the
// reader saw that same text (an edit still on its way through the write-back would otherwise post
// the words before it).
//
// **Submit only on the reader's press.** `github:submit-review` posts the Ready comments into the
// reader's pending review and then submits it as a comment, an approval or a request for changes
// (`ReviewSubmission`); the window sends it only from the Post to GitHub sheet's Submit.
// `main/github/never-submit.test.ts` holds GitHub's own spellings of those three to the one
// pinned document that submits.

// --- the switches that expose a run -------------------------------------------------------------
//
// What main checks at start (`main/github/exposure.ts` says why it checks at all), by name only,
// never by value, and what each exposes. Here rather than in main because Settings ▸ GitHub says
// what the switch the reader started Reviewer with does, and `exposedBy` carries only its name: the
// window reads the kind off the same closed list main checks, as it reads `GH_MIN_VERSION`, so a
// switch added to the list without a kind is a compile error in `exposureKind`.
//
//   - the DevTools protocol (`devtools`): `remote-debugging-port`, `remote-debugging-pipe`,
//     `remote-debugging-address`, `remote-allow-origins`, `auto-open-devtools-for-tabs` — any
//     process on the machine can drive the window: read a token field as it is typed, press Post;
//   - Node's inspector (`inspector`), in case a fuse is ever turned back on: `inspect`,
//     `inspect-brk`, `inspect-port`, `inspect-publish-uid` — code run inside main itself;
//   - network logs (`networkLog`): `log-net-log`, `net-log-capture-mode`, and Chromium's verbose
//     logging (`enable-logging`, `v`, `vmodule`, and Electron's `ELECTRON_ENABLE_LOGGING` /
//     `ELECTRON_LOG_FILE` variables), whose network modules can print request details, an
//     `Authorization` header among them;
//   - traces (`trace`): `trace-startup`, `trace-startup-file`, `enable-tracing`, which record the
//     process's internals to a file;
//   - the TLS that carries the token: `ssl-key-log-file` and the `SSLKEYLOGFILE` environment
//     variable write the session keys to a file (`tlsKeys`); `ignore-certificate-errors` and its
//     `-spki-list` accept a man in the middle (`tlsTrust`);
//   - where the traffic goes (`redirect`): `proxy-server`, `proxy-pac-url`, `host-rules`,
//     `host-resolver-rules` send api.github.com somewhere else. The system's own proxy settings
//     are not a switch and are honoured: that is a corporate network's business, and it still has
//     to present a certificate this Mac trusts.

export const EXPOSING_SWITCHES = [
  "remote-debugging-port",
  "remote-debugging-pipe",
  "remote-debugging-address",
  "remote-allow-origins",
  "auto-open-devtools-for-tabs",
  "inspect",
  "inspect-brk",
  "inspect-port",
  "inspect-publish-uid",
  "log-net-log",
  "net-log-capture-mode",
  "enable-logging",
  "v",
  "vmodule",
  "ssl-key-log-file",
  "ignore-certificate-errors",
  "ignore-certificate-errors-spki-list",
  "proxy-server",
  "proxy-pac-url",
  "host-rules",
  "host-resolver-rules",
  "trace-startup",
  "trace-startup-file",
  "enable-tracing",
] as const;

export const EXPOSING_ENVIRONMENT = [
  "SSLKEYLOGFILE",
  "ELECTRON_ENABLE_LOGGING",
  "ELECTRON_LOG_FILE",
] as const;

/** A command-line switch or environment variable on the lists above, by name only — never its
 * value. */
export const ExposingSwitch = z.enum([...EXPOSING_SWITCHES, ...EXPOSING_ENVIRONMENT]);
export type ExposingSwitch = z.infer<typeof ExposingSwitch>;

/** What a switch hands another program: the window to drive, code run inside the app, a log of
 * its requests, a trace of its internals, the keys to its encrypted connections, its trust in a
 * server's certificate, or where its traffic goes. */
export type ExposureKind =
  | "devtools"
  | "inspector"
  | "networkLog"
  | "trace"
  | "tlsKeys"
  | "tlsTrust"
  | "redirect";

/** The kind of exposure a switch is, as the list above sorts them. A value-returning switch with
 * no `default:`, so a name added to the lists without a kind does not compile. */
export function exposureKind(name: ExposingSwitch): ExposureKind {
  switch (name) {
    case "remote-debugging-port":
    case "remote-debugging-pipe":
    case "remote-debugging-address":
    case "remote-allow-origins":
    case "auto-open-devtools-for-tabs":
      return "devtools";
    case "inspect":
    case "inspect-brk":
    case "inspect-port":
    case "inspect-publish-uid":
      return "inspector";
    case "log-net-log":
    case "net-log-capture-mode":
    case "enable-logging":
    case "v":
    case "vmodule":
    case "ELECTRON_ENABLE_LOGGING":
    case "ELECTRON_LOG_FILE":
      return "networkLog";
    case "trace-startup":
    case "trace-startup-file":
    case "enable-tracing":
      return "trace";
    case "ssl-key-log-file":
    case "SSLKEYLOGFILE":
      return "tlsKeys";
    case "ignore-certificate-errors":
    case "ignore-certificate-errors-spki-list":
      return "tlsTrust";
    case "proxy-server":
    case "proxy-pac-url":
    case "host-rules":
    case "host-resolver-rules":
      return "redirect";
  }
}

/** A gh release, as `gh --version` names it. */
export type GhVersion = { major: number; minor: number; patch: number };

/** The first gh whose `auth status --json hosts` exists: a machine-readable answer that never
 * holds a token and always exits 0. Main reads an older one as `tooOld` (`main/github/gh/gh.ts`);
 * Settings names it to a reader whose gh is too old, so both sides read the one constant. */
export const GH_MIN_VERSION: GhVersion = { major: 2, minor: 81, patch: 0 };

/** `2.81.0`. */
export function ghVersionLabel(version: GhVersion): string {
  return `${version.major}.${version.minor}.${version.patch}`;
}

/** What `github:status` answers: how Reviewer reaches GitHub, which is only ever the reader's
 * `gh`. Not installed, older than the app needs, installed but not signed in to github.com, or
 * connected as `login`; or `exposed`, a packaged run started with a switch that lets another
 * program read its window or its traffic (`main/github/exposure.ts`), on which gh is never run
 * and posting is refused, naming the switches. No version, path or token crosses. */
export const GitHubStatus = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("notInstalled") }),
  z.object({ kind: z.literal("tooOld") }),
  z.object({ kind: z.literal("signedOut") }),
  z.object({ kind: z.literal("connected"), login: GitHubOwner }),
  z.object({ kind: z.literal("exposed"), by: z.array(ExposingSwitch).min(1).max(32) }),
]);
export type GitHubStatus = z.infer<typeof GitHubStatus>;

/** The login gh is signed in as, or null when Reviewer cannot ask GitHub as anyone. */
export function connectedLogin(status: GitHubStatus | null): string | null {
  return status?.kind === "connected" ? status.login : null;
}

// --- posting (C3) ------------------------------------------------------------------------

/** Why posting — or one comment of it — did not happen. `GitHubFailure`'s codes, plus:
 *
 * - `headMoved`: the pull request's head is not the reviewed commit. Nothing was posted; the
 *   renderer asks, and a confirmed re-request names `head` as accepted (`acceptHead`) — the
 *   comments then pin to the reviewed commit and GitHub shows them as outdated.
 * - `pendingReviewConflict`: the reader already has a pending review on this pull request that
 *   the app cannot add to — begun at another commit (its lines would land against the wrong
 *   diff), or more than one. Submit or discard it on GitHub first.
 * - `lineNotInDiff`: GitHub's diff at the reviewed commit does not carry the comment's lines in
 *   one hunk, so GitHub would not take it as a line comment (checked before posting, and what
 *   GitHub's own `thread: null` answer means).
 * - `notPullRequest`: the session is not a review of a pull request with a reviewed commit.
 * - `notPostable`: a comment with no text for the author, or no longer in the session.
 * - `changedSinceShown`: the postable text main holds is not the text the reader was shown — an
 *   edit not yet written back. Nothing was posted; asking again posts the current text.
 * - `alreadySubmitted`: the comment went out with a review the reader has since submitted.
 * - `notPending`: removing a draft that is not pending on GitHub.
 * - `noRecord`: the review was opened before the app kept per-review records; reopen its file.
 * - `recordUnreadable`: the review's progress record is on disk but this build cannot read it
 *   (damaged, or from a newer build). Nothing is posted: posting would have to write a record over
 *   one it cannot read, and the record is what keeps a comment from going out twice.
 * - `debuggingEnabled`: this packaged app was started with a switch that lets another program read
 *   its window or its traffic (`main/github/exposure.ts`); quit and open it normally.
 * - `pendingReviewFull`: the reader's pending review holds more comments than Reviewer reads back
 *   (a hundred), so it could not tell what is already there. Submit or trim it on GitHub first.
 * - `bodyTooLong`: the text, evidence included, is past GitHub's 65,536-character limit.
 * - `submittedMeanwhile`: the pending review was submitted on GitHub while Reviewer was adding to
 *   it; the comment GitHub took went out with it, and the batch stopped.
 * - `ownPullRequest`: an approval or a request for changes on the reader's own pull request,
 *   which GitHub refuses. Nothing was posted or submitted.
 * - `nothingToSubmit`: a comment or a request for changes with no summary and no comment in it.
 * - `notAllPosted`: a comment of the submit was not posted, so the review was not submitted. */
export const GitHubPostFailure = z.discriminatedUnion("code", [
  ...GitHubFailure.options,
  z.object({ code: z.literal("headMoved"), head: CommitSha }),
  z.object({ code: z.literal("pendingReviewConflict") }),
  z.object({ code: z.literal("lineNotInDiff") }),
  z.object({ code: z.literal("notPullRequest") }),
  z.object({ code: z.literal("notPostable") }),
  z.object({ code: z.literal("changedSinceShown") }),
  z.object({ code: z.literal("alreadySubmitted") }),
  z.object({ code: z.literal("notPending") }),
  z.object({ code: z.literal("noRecord") }),
  z.object({ code: z.literal("recordUnreadable") }),
  z.object({ code: z.literal("debuggingEnabled") }),
  z.object({ code: z.literal("pendingReviewFull") }),
  z.object({ code: z.literal("bodyTooLong") }),
  z.object({ code: z.literal("submittedMeanwhile") }),
  z.object({ code: z.literal("ownPullRequest") }),
  z.object({ code: z.literal("nothingToSubmit") }),
  z.object({ code: z.literal("notAllPosted") }),
]);
export type GitHubPostFailure = z.infer<typeof GitHubPostFailure>;

/** A digest of a comment's postable text, as the renderer showed it (`postableDigest`). */
export const PostableDigest = z.string().regex(/^[0-9a-f]{8}$/u);

/** The digest the post request carries for each comment: FNV-1a over the postable text, the
 * hash `fingerprint.ts` already keeps byte-stable. Not a security measure — the renderer is
 * trusted to say what it showed — but a check that main and the screen agree on the words. */
export function postableDigest(postable: string): string {
  return fnv1a(postable).toString(16).padStart(8, "0");
}

/** The most comments one request posts — and so the most the Post to GitHub sheet's button sends
 * at once (`lib/github-posting.ts`'s `postAllBatch`). A review's worth; a bound on what main parses. */
export const POST_BATCH_MAX = 100;

/** GitHub's limit on a comment's text: its API refuses a longer body ("Body is too long (maximum
 * is 65536 characters)"). Counted here in UTF-16 units, which is never fewer than GitHub's
 * characters, so the check can only err towards refusing. */
export const POSTED_BODY_MAX = 65_536;

/** One comment a post or a submit names: its id and the digest of the text the reader saw. */
const PostRequestComment = z.object({ id: z.uuid(), postable: PostableDigest });

export const GitHubPostRequest = z.object({
  sessionId: z.uuid(),
  comments: z.array(PostRequestComment).min(1).max(POST_BATCH_MAX),
  /** The pull request head the reader agreed to post over, after a `headMoved` answer. Only
   * that head: if it moved again in between, main asks again. */
  acceptHead: CommitSha.optional(),
});
export type GitHubPostRequest = z.infer<typeof GitHubPostRequest>;

/** Where a comment stands on GitHub, as far as the app knows: `pending` (a draft in the reader's
 * pending review, visible only to them) or `submitted` (the reader submitted that review on
 * GitHub). A comment with no entry is not posted. */
export const PostedCommentState = z.enum(["pending", "submitted"]);
export type PostedCommentState = z.infer<typeof PostedCommentState>;

/** The web address GitHub gave a comment it created — `https://github.com/<o>/<r>/pull/<n>#discussion_r…`
 * — held to https on github.com and nothing else before main keeps it, because the card opens it
 * as a link: a record edited by hand, or an answer GitHub shaped oddly, must not become a link to
 * anywhere else. Bounded as a guard against a pasted paragraph. */
export const GitHubCommentUrl = z
  .url({ protocol: /^https$/u, hostname: /^github\.com$/u })
  .max(2048)
  // `https://someone@github.com/…` is still github.com, but no comment's address carries a user,
  // and a browser asks about one before it opens the page.
  .refine((url) => {
    const parsed = new URL(url);
    return parsed.username === "" && parsed.password === "";
  });
export type GitHubCommentUrl = z.infer<typeof GitHubCommentUrl>;

/** One comment on GitHub: where it stands, a digest of the postable text that went (null for
 * a record written without one), so the card can tell when the text on screen has been edited
 * since — GitHub still has the old words — and the comment's own page on GitHub, null for a
 * record written before the app kept it. */
export const PostedComment = z.object({
  state: PostedCommentState,
  postable: PostableDigest.nullable(),
  url: GitHubCommentUrl.nullable(),
});
export type PostedComment = z.infer<typeof PostedComment>;

/** The posted state of a session's comments, by comment id. `unverified` is why the states were
 * not checked against GitHub just now — no token, a failed request — and null when they were;
 * unverified states are the record's last word, still shown, and said to be so. */
export const GitHubPostedState = z.object({
  comments: z.record(z.uuid(), PostedComment),
  unverified: GitHubPostFailure.nullable(),
});
export type GitHubPostedState = z.infer<typeof GitHubPostedState>;

/** What happened to one comment of a post:
 *
 * - `posted`: now a draft in the reader's pending review.
 * - `alreadyPending`: it was already there — recorded, or found by its path, line and text after
 *   an answer that never arrived — so nothing was posted again.
 * - `failed`: not posted, and why.
 * - `skipped`: not tried; an earlier failure in the batch stopped it (no network, a refused
 *   token), and trying the rest would only fail the same way. `because` is that failure. */
export const GitHubPostOutcome = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("posted") }),
  z.object({ kind: z.literal("alreadyPending") }),
  z.object({ kind: z.literal("failed"), failure: GitHubPostFailure }),
  z.object({ kind: z.literal("skipped"), because: GitHubPostFailure }),
]);
export type GitHubPostOutcome = z.infer<typeof GitHubPostOutcome>;

/** A post's answer: each comment's outcome, the posted states after it, and — when the batch
 * stopped partway — what stopped it. */
export const GitHubPostResult = z.object({
  outcomes: z.record(z.uuid(), GitHubPostOutcome),
  state: GitHubPostedState,
  stoppedBy: GitHubPostFailure.nullable(),
});
export type GitHubPostResult = z.infer<typeof GitHubPostResult>;

/** Every posting answer: a value, or a failure that stopped it before any comment was tried. */
export function GitHubPostResultOf<Value extends z.ZodType>(value: Value) {
  return z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value }),
    z.object({ ok: z.literal(false), failure: GitHubPostFailure }),
  ]);
}

export type GitHubPostAnswer<T> =
  | { ok: true; value: T }
  | { ok: false; failure: GitHubPostFailure };

export const GitHubPostResponse = GitHubPostResultOf(GitHubPostResult);
export type GitHubPostResponse = GitHubPostAnswer<GitHubPostResult>;

/** The posted state of one session — re-checked against GitHub when there is something to check
 * and a token to check it with (C3 step 5). */
export const GitHubPostedRequest = z.object({ sessionId: z.uuid() });
export type GitHubPostedRequest = z.infer<typeof GitHubPostedRequest>;

export const GitHubPostedResponse = GitHubPostResultOf(GitHubPostedState);
export type GitHubPostedResponse = GitHubPostAnswer<GitHubPostedState>;

/** Remove one pending draft (C3 step 6). */
export const GitHubDeletePendingRequest = z.object({ sessionId: z.uuid(), commentId: z.uuid() });
export type GitHubDeletePendingRequest = z.infer<typeof GitHubDeletePendingRequest>;

export const GitHubDeletePendingResponse = GitHubPostResultOf(GitHubPostedState);
export type GitHubDeletePendingResponse = GitHubPostAnswer<GitHubPostedState>;

// --- submitting the review ----------------------------------------------------------------

/** How the reader submits their review: as comments only, an approval, or a request for changes.
 * GitHub's own values for these are spelled only in `main/github/graphql-documents.ts`. */
export const ReviewSubmission = z.enum(["comment", "approve", "requestChanges"]);
export type ReviewSubmission = z.infer<typeof ReviewSubmission>;

/** Whether a submission must carry something, a summary or a comment, to be one GitHub takes. */
export function submissionNeedsContent(submitAs: ReviewSubmission): boolean {
  switch (submitAs) {
    case "comment":
    case "requestChanges":
      return true;
    case "approve":
      return false;
  }
}

/** Post these comments into the reader's pending review, then submit it. `comments` may be empty:
 * the review then goes with the drafts already pending, or with the summary alone. */
export const GitHubSubmitRequest = z.object({
  sessionId: z.uuid(),
  comments: z.array(PostRequestComment).max(POST_BATCH_MAX),
  submitAs: ReviewSubmission,
  summary: z.string().max(POSTED_BODY_MAX),
  acceptHead: CommitSha.optional(),
});
export type GitHubSubmitRequest = z.infer<typeof GitHubSubmitRequest>;

/** A submit's answer once posting ran: what posting came to, and why the review was not
 * submitted, or null when it was. */
export const GitHubSubmitResult = z.object({
  post: GitHubPostResult,
  notSubmitted: GitHubPostFailure.nullable(),
});
export type GitHubSubmitResult = z.infer<typeof GitHubSubmitResult>;

export const GitHubSubmitResponse = GitHubPostResultOf(GitHubSubmitResult);
export type GitHubSubmitResponse = GitHubPostAnswer<GitHubSubmitResult>;

// --- the record (C3 step 4) --------------------------------------------------------------

/** A GitHub GraphQL node id (`PRR_kwDO…`, or a legacy base64 one). Opaque; held to a charset
 * and a length so a hand-edited record cannot put anything else into a query variable. */
export const GitHubNodeId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_=+/-]+$/u);

/** One posted comment: the pending review it went into, the thread and comment GitHub made for
 * it (the thread is null for one found by its text after a lost answer — GitHub's comment does
 * not name its thread), whether that review is still pending or was submitted, a digest of the
 * postable text that went, and the comment's address on GitHub when GitHub gave one. */
export const GitHubPostedRecordEntry = z.object({
  reviewId: GitHubNodeId,
  threadId: GitHubNodeId.nullable(),
  commentId: GitHubNodeId,
  state: PostedCommentState,
  /** `postableDigest` of the postable text that went. */
  postable: PostableDigest,
  /** Absent in a record written before the app kept it, and dropped — not the whole record — when
   * a hand edit leaves it anything but a github.com address: the link is a convenience, the
   * record is what stops a second copy. A build older than this field (0.6.0) drops it from every
   * entry when it writes the posting record, which is the known cost of downgrading: the comments
   * stay posted and recorded, and lose only their links. */
  url: GitHubCommentUrl.optional().catch(undefined),
});
export type GitHubPostedRecordEntry = z.infer<typeof GitHubPostedRecordEntry>;

/** What was posted from one review, kept in its progress record (`shared/review-progress.ts`,
 * `main/review/progress.ts`) beside the read marks — reader state, never the artifact's.
 *
 * Keyed by `commentFingerprint`, like the resolution marks, because a comment's id is minted
 * fresh at every import and the record has to survive closing and reopening the review. The
 * fingerprint leaves `postable` out, so editing the text after posting keeps the record; editing
 * the *finding* does not (`fingerprint.ts` says why) — and then the content match in
 * `main/github/posting.ts` is what still stops a second copy.
 *
 * `pullRequest` and `reviewedHead` say what the record is about: a record left from another pull
 * request or another reviewed commit is not this review's and is ignored, not merged. Only main
 * writes it; the session write-back carries it through untouched. */
export const GitHubPostRecord = z.object({
  pullRequest: PullRequest,
  reviewedHead: CommitSha,
  comments: z.record(z.string().regex(/^[0-9a-f]{8}$/u), GitHubPostedRecordEntry),
});
export type GitHubPostRecord = z.infer<typeof GitHubPostRecord>;
