import * as z from "zod";
import { ArchivedAt } from "./archive";
import { CommitSha, GitFailure, ReviewRef } from "./git";
import { PullRequest } from "./pull-request";
import { ReviewVerdict } from "./review";
import { ReviewProgressSummary } from "./review-progress";
import { SessionId } from "./session";

export const RefusedEntryReason = z.enum([
  "tooDeep",
  "link",
  "special",
  "badName",
  "duplicate",
  "encrypted",
  "unsupportedMethod",
  "corrupt",
  "changed",
]);
export type RefusedEntryReason = z.infer<typeof RefusedEntryReason>;

export const ReviewOpenFailure = z.discriminatedUnion("code", [
  z.object({ code: z.literal("wrongExtension") }),
  z.object({ code: z.literal("fileNotFound") }),
  z.object({ code: z.literal("wrongType"), expected: z.enum(["folder", "file"]) }),
  z.object({ code: z.literal("tooLarge") }),
  z.object({ code: z.literal("unreadable") }),
  z.object({ code: z.literal("tooManyEntries") }),
  z.object({ code: z.literal("refusedEntry"), name: z.string(), reason: RefusedEntryReason }),
  z.object({ code: z.literal("notAZip"), reason: z.enum(["unreadable", "manyFolders"]) }),
  z.object({ code: z.literal("invalidContent"), reason: z.string() }),
  z.object({ code: z.literal("repoUnavailable"), reason: GitFailure }),
  z.object({ code: z.literal("refsUnavailable"), missing: z.array(ReviewRef).min(1) }),
  z.object({ code: z.literal("patchMismatch") }),
]);
export type ReviewOpenFailure = z.infer<typeof ReviewOpenFailure>;

export const ReviewOpenOutcome = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("opened"), sessionId: SessionId, created: z.boolean().default(true) }),
  z.object({ kind: z.literal("canceled") }),
]);
export type ReviewOpenOutcome = z.infer<typeof ReviewOpenOutcome>;

export const ReviewOpenResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: ReviewOpenOutcome }),
  z.object({ ok: z.literal(false), failure: ReviewOpenFailure }),
]);
export type ReviewOpenResponse = z.infer<typeof ReviewOpenResponse>;

export const ReviewOpenPathRequest = z.object({ path: z.string().min(1) });
export type ReviewOpenPathRequest = z.infer<typeof ReviewOpenPathRequest>;

export const ReviewLocateRepoRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session"), sessionId: SessionId }),
  z.object({ kind: z.literal("artifact"), path: z.string().min(1) }),
]);
export type ReviewLocateRepoRequest = z.infer<typeof ReviewLocateRepoRequest>;

export const RecentReviewSummary = z.object({
  repoPath: z.string(),
  repoName: z.string(),
  base: ReviewRef,
  head: ReviewRef,
  title: z.string().nullable(),
  comments: z.number().int().nonnegative(),
  blocking: z.number().int().nonnegative().default(0),
  layers: z.number().int().nonnegative(),
  portable: z.boolean(),
  verdict: ReviewVerdict.nullable(),
  pr: PullRequest.nullable().default(null),
  pending: z.number().int().nonnegative().default(0),
  reviewedHead: CommitSha.nullable().default(null),
});
export type RecentReviewSummary = z.infer<typeof RecentReviewSummary>;

export const RecentReview = z.object({
  path: z.string().min(1),
  modified: z.iso.datetime(),
  summary: RecentReviewSummary.nullable(),
  progress: ReviewProgressSummary.nullable().default(null),
  archivedAt: ArchivedAt.optional(),
});
export type RecentReview = z.infer<typeof RecentReview>;

export const RecentReviewsResponse = z.object({
  dir: z.string().min(1),
  reviews: z.array(RecentReview),
  truncated: z.number().int().nonnegative(),
  unreadable: z.boolean(),
});
export type RecentReviewsResponse = z.infer<typeof RecentReviewsResponse>;
