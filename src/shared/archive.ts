import * as z from "zod";
import { BranchName, CommitSha, RepoPath } from "./git";
import { GitHubPullRequest } from "./pull-request";
import type { GitHubQueueItem } from "./github-ipc";
import type { LocalBranch } from "./local-branches-ipc";

// What the reader put away: pull requests of their review queue they will not review, and reviews
// they are done with. Archiving hides a row and nothing more: no review file, worktree or GitHub
// state is touched. Main keeps the record (`main/archive.ts`, one key of the app store) and marks
// the rows it hands the window (`archivedAt` on a queue item and on a recent review), so the window
// joins nothing and an archived row is known wherever the row is.
//
// A pull request comes back on its own when GitHub asks for the reader's review again after the
// archive. GitHub's answer has no time for a request, only the request itself
// (`viewerLatestReviewRequest`'s node id), and a new request is a new node: GitHub drops the request
// once the reader reviews, and a re-request makes another. So the record keeps the id of the request
// open when the reader archived (or none), and a different one open now is a fresh request.
//
// One of the reader's own branches comes back the same way when its head moves: the record keeps
// the tip it had when archived, and new commits on it are a reason to look again.

/** When something was archived. */
export const ArchivedAt = z.iso.datetime({ offset: true });

/** A GitHub review request's node id, opaque: the new style (`RR_kw…`) and the old base64 one. */
export const ReviewRequestId = z.string().regex(/^[A-Za-z0-9_=+/-]{1,200}$/u);
export type ReviewRequestId = z.infer<typeof ReviewRequestId>;

/** One archived pull request: when, and the request for the reader's review open then. */
export const ArchivedPullRequest = z.object({
  archivedAt: ArchivedAt,
  request: ReviewRequestId.nullable(),
});
export type ArchivedPullRequest = z.infer<typeof ArchivedPullRequest>;

export const ArchivedReview = z.object({ archivedAt: ArchivedAt });
export type ArchivedReview = z.infer<typeof ArchivedReview>;

/** One archived branch: when, and its tip then. */
export const ArchivedBranch = z.object({ archivedAt: ArchivedAt, head: CommitSha });
export type ArchivedBranch = z.infer<typeof ArchivedBranch>;

/** Pull requests by login (lowercased, so one account's archive is never another's) and then by
 * `pullRequestKey`; reviews by their real path (`review/guard.ts`'s `reviewIdentity`), so a review
 * listed through a linked `RVW_HOME` and by its own path is one entry; branches by
 * `localBranchKey`. */
export type ArchiveRecord = {
  pullRequests: Readonly<Record<string, Readonly<Record<string, ArchivedPullRequest>>>>;
  reviews: Readonly<Record<string, ArchivedReview>>;
  branches: Readonly<Record<string, ArchivedBranch>>;
};

const Loose = z.record(z.string(), z.unknown());

/** The entries of `raw` that parse as `entry`; anything else, or a `raw` that is no map, is none. */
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

/** The record as stored, read entry by entry: a damaged entry costs that row's archive, never the
 * rest, and an unreadable key reads as nothing archived. */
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

/** Whether GitHub asked for the reader's review again since `entry` was archived: a request is open
 * now and it is not the one open then. A request whose id did not parse says nothing, and the pull
 * request stays archived. */
export function askedAgainSince(entry: ArchivedPullRequest, item: GitHubQueueItem): boolean {
  return item.request !== undefined && item.request !== entry.request;
}

/** Whether `branch` has moved since `entry` was archived: its tip is not the one archived. */
export function movedSince(entry: ArchivedBranch, branch: LocalBranch): boolean {
  return branch.tip !== entry.head;
}

/** Rows split by whether main marked them archived, each in its list's order. */
export function splitArchived<Row extends { archivedAt?: string | undefined }>(
  rows: readonly Row[],
): { shown: Row[]; archived: Row[] } {
  return {
    shown: rows.filter((row) => row.archivedAt === undefined),
    archived: rows.filter((row) => row.archivedAt !== undefined),
  };
}

/** Archive or unarchive one row. A pull request carries the request for the reader's review open on
 * it now, so main can tell a later request from this one; main decides whose archive it is (the
 * login `gh` is signed in as). A review is named by the path the listing gave. A branch carries its
 * tip as the row showed it, so main can tell new commits from it. */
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

/** Kept, or why not: no `gh` signed in to say whose archive a pull request goes in, or the store
 * refused the write. */
export const ArchiveSetResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), failure: z.enum(["notSignedIn", "writeFailed"]) }),
]);
export type ArchiveSetResponse = z.infer<typeof ArchiveSetResponse>;
