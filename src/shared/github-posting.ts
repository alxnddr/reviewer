import * as z from "zod";
import { fnv1a } from "./fingerprint";
import { CommitSha } from "./git";
import { GitHubFailure } from "./github-ipc";
import { GitHubOwner, PullRequest } from "./pull-request";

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

export const ExposingSwitch = z.enum([...EXPOSING_SWITCHES, ...EXPOSING_ENVIRONMENT]);
export type ExposingSwitch = z.infer<typeof ExposingSwitch>;

export type ExposureKind =
  | "devtools"
  | "inspector"
  | "networkLog"
  | "trace"
  | "tlsKeys"
  | "tlsTrust"
  | "redirect";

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

export type GhVersion = { major: number; minor: number; patch: number };

// The first gh with `auth status --json hosts`, whose answer never holds a token.
export const GH_MIN_VERSION: GhVersion = { major: 2, minor: 81, patch: 0 };

export function ghVersionLabel(version: GhVersion): string {
  return `${version.major}.${version.minor}.${version.patch}`;
}

export const GitHubStatus = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("notInstalled") }),
  z.object({ kind: z.literal("tooOld") }),
  z.object({ kind: z.literal("signedOut") }),
  z.object({ kind: z.literal("connected"), login: GitHubOwner }),
  z.object({ kind: z.literal("exposed"), by: z.array(ExposingSwitch).min(1).max(32) }),
]);
export type GitHubStatus = z.infer<typeof GitHubStatus>;

export function connectedLogin(status: GitHubStatus | null): string | null {
  return status?.kind === "connected" ? status.login : null;
}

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

export const PostableDigest = z.string().regex(/^[0-9a-f]{8}$/u);

export function postableDigest(postable: string): string {
  return fnv1a(postable).toString(16).padStart(8, "0");
}

export const POST_BATCH_MAX = 100;

export const POSTED_BODY_MAX = 65_536;

const PostRequestComment = z.object({ id: z.uuid(), postable: PostableDigest });

export const GitHubPostRequest = z.object({
  sessionId: z.uuid(),
  comments: z.array(PostRequestComment).min(1).max(POST_BATCH_MAX),
  acceptHead: CommitSha.optional(),
});
export type GitHubPostRequest = z.infer<typeof GitHubPostRequest>;

export const PostedCommentState = z.enum(["pending", "submitted"]);
export type PostedCommentState = z.infer<typeof PostedCommentState>;

export const GitHubCommentUrl = z
  .url({ protocol: /^https$/u, hostname: /^github\.com$/u })
  .max(2048)
  .refine((url) => {
    const parsed = new URL(url);
    return parsed.username === "" && parsed.password === "";
  });
export type GitHubCommentUrl = z.infer<typeof GitHubCommentUrl>;

export const PostedComment = z.object({
  state: PostedCommentState,
  postable: PostableDigest.nullable(),
  url: GitHubCommentUrl.nullable(),
});
export type PostedComment = z.infer<typeof PostedComment>;

export const GitHubPostedState = z.object({
  comments: z.record(z.uuid(), PostedComment),
  unverified: GitHubPostFailure.nullable(),
});
export type GitHubPostedState = z.infer<typeof GitHubPostedState>;

export const GitHubPostOutcome = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("posted") }),
  z.object({ kind: z.literal("alreadyPending") }),
  z.object({ kind: z.literal("failed"), failure: GitHubPostFailure }),
  z.object({ kind: z.literal("skipped"), because: GitHubPostFailure }),
]);
export type GitHubPostOutcome = z.infer<typeof GitHubPostOutcome>;

export const GitHubPostResult = z.object({
  outcomes: z.record(z.uuid(), GitHubPostOutcome),
  state: GitHubPostedState,
  stoppedBy: GitHubPostFailure.nullable(),
});
export type GitHubPostResult = z.infer<typeof GitHubPostResult>;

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

export const GitHubPostedRequest = z.object({ sessionId: z.uuid() });
export type GitHubPostedRequest = z.infer<typeof GitHubPostedRequest>;

export const GitHubPostedResponse = GitHubPostResultOf(GitHubPostedState);
export type GitHubPostedResponse = GitHubPostAnswer<GitHubPostedState>;

export const GitHubDeletePendingRequest = z.object({ sessionId: z.uuid(), commentId: z.uuid() });
export type GitHubDeletePendingRequest = z.infer<typeof GitHubDeletePendingRequest>;

export const GitHubDeletePendingResponse = GitHubPostResultOf(GitHubPostedState);
export type GitHubDeletePendingResponse = GitHubPostAnswer<GitHubPostedState>;

export const ReviewSubmission = z.enum(["comment", "approve", "requestChanges"]);
export type ReviewSubmission = z.infer<typeof ReviewSubmission>;

export function submissionNeedsContent(submitAs: ReviewSubmission): boolean {
  switch (submitAs) {
    case "comment":
    case "requestChanges":
      return true;
    case "approve":
      return false;
  }
}

export const GitHubSubmitRequest = z.object({
  sessionId: z.uuid(),
  comments: z.array(PostRequestComment).max(POST_BATCH_MAX),
  submitAs: ReviewSubmission,
  summary: z.string().max(POSTED_BODY_MAX),
  acceptHead: CommitSha.optional(),
});
export type GitHubSubmitRequest = z.infer<typeof GitHubSubmitRequest>;

export const GitHubSubmitResult = z.object({
  post: GitHubPostResult,
  notSubmitted: GitHubPostFailure.nullable(),
});
export type GitHubSubmitResult = z.infer<typeof GitHubSubmitResult>;

export const GitHubSubmitResponse = GitHubPostResultOf(GitHubSubmitResult);
export type GitHubSubmitResponse = GitHubPostAnswer<GitHubSubmitResult>;

export const GitHubNodeId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_=+/-]+$/u);

export const GitHubPostedRecordEntry = z.object({
  reviewId: GitHubNodeId,
  threadId: GitHubNodeId.nullable(),
  commentId: GitHubNodeId,
  state: PostedCommentState,
  postable: PostableDigest,
  // Absent in records from builds before the field; a bad value drops the link, never the record.
  url: GitHubCommentUrl.optional().catch(undefined),
});
export type GitHubPostedRecordEntry = z.infer<typeof GitHubPostedRecordEntry>;

export const GitHubPostRecord = z.object({
  pullRequest: PullRequest,
  reviewedHead: CommitSha,
  comments: z.record(z.string().regex(/^[0-9a-f]{8}$/u), GitHubPostedRecordEntry),
});
export type GitHubPostRecord = z.infer<typeof GitHubPostRecord>;
