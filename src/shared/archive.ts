import * as z from "zod";
import { BranchName, CommitSha, RepoPath } from "./git";
import { GitHubPullRequest } from "./pull-request";
import type { GitHubQueueItem } from "./github-ipc";
import type { LocalBranch } from "./local-branches-ipc";

export const ArchivedAt = z.iso.datetime({ offset: true });

export const ReviewRequestId = z.string().regex(/^[A-Za-z0-9_=+/-]{1,200}$/u);
export type ReviewRequestId = z.infer<typeof ReviewRequestId>;

export const ArchivedPullRequest = z.object({
  archivedAt: ArchivedAt,
  request: ReviewRequestId.nullable(),
});
export type ArchivedPullRequest = z.infer<typeof ArchivedPullRequest>;

export const ArchivedReview = z.object({ archivedAt: ArchivedAt });
export type ArchivedReview = z.infer<typeof ArchivedReview>;

export const ArchivedBranch = z.object({ archivedAt: ArchivedAt, head: CommitSha });
export type ArchivedBranch = z.infer<typeof ArchivedBranch>;

export type ArchiveRecord = {
  pullRequests: Readonly<Record<string, Readonly<Record<string, ArchivedPullRequest>>>>;
  reviews: Readonly<Record<string, ArchivedReview>>;
  branches: Readonly<Record<string, ArchivedBranch>>;
};

const Loose = z.record(z.string(), z.unknown());

function salvaged<Entry>(raw: unknown, entry: z.ZodType<Entry>): Record<string, Entry> {
  const map = Loose.safeParse(raw);
  if (!map.success) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(map.data).flatMap(([key, value]) => {
      const read = entry.safeParse(value);
      return read.success ? [[key, read.data] as const] : [];
    }),
  );
}

export function readArchiveRecord(raw: unknown): ArchiveRecord {
  const top = Loose.safeParse(raw);
  const value = top.success ? top.data : {};
  const byLogin = Loose.safeParse(value["pullRequests"]);
  return {
    pullRequests: Object.fromEntries(
      Object.entries(byLogin.success ? byLogin.data : {}).map(([login, entries]) => [
        login,
        salvaged(entries, ArchivedPullRequest),
      ]),
    ),
    reviews: salvaged(value["reviews"], ArchivedReview),
    branches: salvaged(value["branches"], ArchivedBranch),
  };
}

export function askedAgainSince(entry: ArchivedPullRequest, item: GitHubQueueItem): boolean {
  return item.request !== undefined && item.request !== entry.request;
}

export function movedSince(entry: ArchivedBranch, branch: LocalBranch): boolean {
  return branch.tip !== entry.head;
}

export function splitArchived<Row extends { archivedAt?: string | undefined }>(
  rows: readonly Row[],
): { shown: Row[]; archived: Row[] } {
  return {
    shown: rows.filter((row) => row.archivedAt === undefined),
    archived: rows.filter((row) => row.archivedAt !== undefined),
  };
}

export const ArchiveSetRequest = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pullRequest"),
    pullRequest: GitHubPullRequest,
    request: ReviewRequestId.nullable(),
    archived: z.boolean(),
  }),
  z.object({ kind: z.literal("review"), path: z.string().min(1), archived: z.boolean() }),
  z.object({
    kind: z.literal("branch"),
    repo: RepoPath,
    branch: BranchName,
    head: CommitSha,
    archived: z.boolean(),
  }),
]);
export type ArchiveSetRequest = z.infer<typeof ArchiveSetRequest>;

export const ArchiveSetResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), failure: z.enum(["notSignedIn", "writeFailed"]) }),
]);
export type ArchiveSetResponse = z.infer<typeof ArchiveSetResponse>;
