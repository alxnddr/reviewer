import type { CommitSha } from "../../shared/git";
import type { GitHubPostRecord } from "../../shared/github-posting";
import type { PullRequest } from "../../shared/pull-request";
import type { Session } from "../../shared/session";
import type { GitHubAuth, GitHubClient } from "./client";
import type { DiffChecker } from "./diff-check";
import type { PendingReview } from "./pending-read";
import {
  fail,
  recordFor,
  reviewOf,
  withCopies,
  type PostableReview,
  type PostedEntries,
  type Refused,
  type ReviewFound,
  type StoredRecord,
} from "./posting-record";
import type { PullRequestReader, PullRequestSnapshot } from "./rest";

export type PostingDeps = {
  client: GitHubClient;
  authFor: () => Promise<GitHubAuth | null>;
  readPullRequest: PullRequestReader;
  indexAt: DiffChecker["indexAt"];
  findSession: (id: string) => Session | undefined;
  records: {
    read: (artifactPath: string) => Promise<StoredRecord>;
    write: (artifactPath: string, record: GitHubPostRecord) => Promise<boolean>;
    elsewhere: (
      artifactPath: string,
      pr: PullRequest,
      reviewedHead: CommitSha,
    ) => Promise<PostedEntries>;
  };
  includeEvidence: () => boolean;
  exposedBy: () => readonly string[];
  pause?: (ms: number) => Promise<void>;
  now?: () => number;
};

export type PosterContext = {
  deps: PostingDeps;
  now: () => number;
  pause: (ms: number) => Promise<void>;
};

export function openForWrite(context: PosterContext, sessionId: string): ReviewFound {
  const found = reviewOf(context.deps.findSession(sessionId));
  if (found.ok && context.deps.exposedBy().length > 0) {
    return fail({ code: "debuggingEnabled" });
  }
  return found;
}

export type Connected = {
  stored: GitHubPostRecord | null;
  auth: GitHubAuth;
  info: PullRequestSnapshot;
};

export async function connect(
  context: PosterContext,
  review: PostableReview,
  acceptHead: CommitSha | undefined,
): Promise<{ ok: true; value: Connected } | Refused> {
  const { deps } = context;
  const stored = await deps.records.read(review.artifactPath);
  if (!stored.ok) {
    return fail({ code: "recordUnreadable" });
  }
  const auth = await deps.authFor();
  if (auth === null) {
    return fail({ code: "noToken" });
  }
  const info = await deps.readPullRequest(review.pr, { fresh: true, auth });
  if (!info.ok) {
    return fail(info.failure);
  }
  if (info.value.head !== review.reviewedHead && acceptHead !== info.value.head) {
    return fail({ code: "headMoved", head: info.value.head });
  }
  return { ok: true, value: { stored: stored.record, auth, info: info.value } };
}

export type RecordPlace = Pick<PostableReview, "pr" | "reviewedHead" | "artifactPath">;

export async function recordWithCopies(
  context: PosterContext,
  place: RecordPlace,
  stored: GitHubPostRecord | null,
): Promise<GitHubPostRecord> {
  const { pr, reviewedHead, artifactPath } = place;
  return withCopies(
    recordFor(stored, pr, reviewedHead),
    await context.deps.records.elsewhere(artifactPath, pr, reviewedHead),
  );
}

export async function currentRecord(
  context: PosterContext,
  place: RecordPlace,
): Promise<GitHubPostRecord> {
  const stored = await context.deps.records.read(place.artifactPath);
  return recordWithCopies(context, place, stored.ok ? stored.record : null);
}

export type AtHead = { ok: true; pending: PendingReview | null } | Refused;

export function onlyPendingAt(mine: readonly PendingReview[], reviewedHead: CommitSha): AtHead {
  const [first, ...others] = mine;
  if (others.length > 0 || (first !== undefined && first.commit !== reviewedHead)) {
    return fail({ code: "pendingReviewConflict" });
  }
  return { ok: true, pending: first ?? null };
}
