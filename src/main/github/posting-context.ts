import { commentFingerprint } from "../../shared/fingerprint";
import type { CommitSha } from "../../shared/git";
import type {
  GitHubCommentUrl,
  GitHubPostedState,
  GitHubPostFailure,
  GitHubPostRecord,
} from "../../shared/github-posting";
import { samePullRequest, type PullRequest } from "../../shared/pull-request";
import type { Comment } from "../../shared/review";
import type { Session } from "../../shared/session";
import type { GitHubAuth, GitHubClient } from "./client";
import type { DiffChecker } from "./diff-check";
import type { PendingReview } from "./pending-read";
import type { PullRequestReader, PullRequestSnapshot } from "./rest";

export type PostedEntries = GitHubPostRecord["comments"];

export type StoredRecord = { ok: true; record: GitHubPostRecord | null } | { ok: false };

export type PostableReview = {
  session: Session;
  pr: PullRequest;
  reviewedHead: CommitSha;
  artifactPath: string;
};

export type ReviewFound =
  | { ok: true; review: PostableReview }
  | { ok: false; failure: GitHubPostFailure };

export function reviewOf(session: Session | undefined): ReviewFound {
  const pr = session?.reviewOrigin?.pr ?? null;
  const reviewedHead = session?.reviewOrigin?.reviewedHead ?? null;
  if (session === undefined || pr === null || reviewedHead === null) {
    return { ok: false, failure: { code: "notPullRequest" } };
  }
  if (session.reviewPath === null) {
    return { ok: false, failure: { code: "noRecord" } };
  }
  return { ok: true, review: { session, pr, reviewedHead, artifactPath: session.reviewPath } };
}

export function recordFor(
  stored: GitHubPostRecord | null,
  pr: PullRequest,
  reviewedHead: CommitSha,
): GitHubPostRecord {
  return stored !== null &&
    samePullRequest(stored.pullRequest, pr) &&
    stored.reviewedHead === reviewedHead
    ? { ...stored, comments: { ...stored.comments } }
    : { pullRequest: pr, reviewedHead, comments: {} };
}

export function withCopies(record: GitHubPostRecord, elsewhere: PostedEntries): GitHubPostRecord {
  const comments = { ...record.comments };
  for (const [fingerprint, entry] of Object.entries(elsewhere)) {
    comments[fingerprint] ??= entry;
  }
  return { ...record, comments };
}

export function postedStateOf(
  comments: readonly Comment[],
  record: GitHubPostRecord,
  unverified: GitHubPostFailure | null,
): GitHubPostedState {
  const states: GitHubPostedState["comments"] = {};
  for (const comment of comments) {
    const entry = record.comments[commentFingerprint(comment)];
    if (entry !== undefined) {
      states[comment.id] = { state: entry.state, postable: entry.postable, url: entry.url ?? null };
    }
  }
  return { comments: states, unverified };
}

export function withUrl(url: GitHubCommentUrl | null): { url?: GitHubCommentUrl } {
  return url === null ? {} : { url };
}

export type Refused = { ok: false; failure: GitHubPostFailure };

export function fail(failure: GitHubPostFailure): Refused {
  return { ok: false, failure };
}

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
