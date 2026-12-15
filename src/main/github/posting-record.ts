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
