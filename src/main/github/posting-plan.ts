import { placesOnDiff, remotePath, type RemoteDiffIndex } from "../../shared/diff/remote-diff";
import { commentFingerprint } from "../../shared/fingerprint";
import {
  POSTED_BODY_MAX,
  postableDigest,
  type GitHubPostFailure,
  type GitHubPostOutcome,
  type GitHubPostRecord,
  type GitHubPostRequest,
} from "../../shared/github-posting";
import { hasPostable, postableComment } from "../../shared/postable-comment";
import type { Comment } from "../../shared/review";
import type { DiffSide, PendingComment, PendingReview } from "./pending-read";
import { fail, withUrl, type PostableReview, type Refused } from "./posting-context";

export type Planned = {
  comment: Comment;
  fingerprint: string;
  path: string;
  side: DiffSide;
  body: string;
  digest: string;
};

export type Outcomes = Record<string, GitHubPostOutcome>;

// A timeout, network error or 5xx on a write may still have landed: read back before deciding.
export function uncertain(failure: GitHubPostFailure): boolean {
  return (
    failure.code === "timeout" ||
    failure.code === "network" ||
    failure.code === "unavailable" ||
    failure.code === "badResponse"
  );
}

function sameText(a: string, b: string): boolean {
  const normal = (text: string): string => text.replaceAll("\r\n", "\n").trimEnd();
  return normal(a) === normal(b);
}

export function isSameComment(pending: PendingComment, planned: Planned): boolean {
  const { startLine, endLine } = planned.comment;
  const range = startLine !== endLine;
  return (
    pending.path === planned.path &&
    pending.line === endLine &&
    (pending.startLine ?? pending.line) === startLine &&
    (pending.side === null || pending.side === planned.side) &&
    (!range || pending.startSide === null || pending.startSide === planned.side) &&
    sameText(pending.body, planned.body)
  );
}

function sideOf(comment: Comment): DiffSide {
  switch (comment.side) {
    case "additions":
      return "RIGHT";
    case "deletions":
      return "LEFT";
  }
}

export type Chosen = { ok: true; chosen: Comment[] } | Refused;

export function chosenComments(
  comments: readonly Comment[],
  asked: GitHubPostRequest["comments"],
): Chosen {
  const chosen: Comment[] = [];
  for (const { id, postable } of asked) {
    const comment = comments.find((candidate) => candidate.id === id);
    if (comment === undefined || !hasPostable(comment)) {
      return fail({ code: "notPostable" });
    }
    if (postableDigest(comment.postable) !== postable) {
      return fail({ code: "changedSinceShown" });
    }
    if (!chosen.includes(comment)) {
      chosen.push(comment);
    }
  }
  return { ok: true, chosen };
}

export type PlanInput = {
  review: PostableReview;
  chosen: readonly Comment[];
  index: RemoteDiffIndex;
  record: GitHubPostRecord;
  includeEvidence: boolean;
};

type Placed = { ok: true; planned: Planned } | Refused;

function placed(comment: Comment, input: PlanInput): Placed {
  const { review, index, record } = input;
  const fingerprint = commentFingerprint(comment);
  if (record.comments[fingerprint]?.state === "submitted") {
    return fail({ code: "alreadySubmitted" });
  }
  const path = remotePath(comment, index);
  const body = postableComment(comment, {
    includeEvidence: input.includeEvidence,
    references: {
      kind: "github",
      owner: review.pr.owner,
      repo: review.pr.repo,
      sha: review.reviewedHead,
      absentAtHead: index.absentAtHead,
    },
  });
  if (path === null || !placesOnDiff(comment, index.geometry)) {
    return fail({ code: "lineNotInDiff" });
  }
  if (body === null || !hasPostable(comment)) {
    return fail({ code: "notPostable" });
  }
  if (body.length > POSTED_BODY_MAX) {
    return fail({ code: "bodyTooLong" });
  }
  const digest = postableDigest(comment.postable);
  return { ok: true, planned: { comment, fingerprint, path, side: sideOf(comment), body, digest } };
}

export function plan(input: PlanInput, outcomes: Outcomes): Planned[] {
  const planned: Planned[] = [];
  for (const comment of input.chosen) {
    const one = placed(comment, input);
    if (one.ok) {
      planned.push(one.planned);
    } else {
      outcomes[comment.id] = { kind: "failed", failure: one.failure };
    }
  }
  return planned;
}

export type MatchInput = {
  planned: readonly Planned[];
  settled: ReadonlySet<Planned>;
  pending: PendingReview | null;
  record: GitHubPostRecord;
};

function alreadyIn(pending: PendingReview, item: Planned, record: GitHubPostRecord): boolean {
  const recorded = record.comments[item.fingerprint];
  if (recorded !== undefined && recorded.reviewId === pending.id) {
    if (pending.comments.some((candidate) => candidate.id === recorded.commentId)) {
      return true;
    }
    delete record.comments[item.fingerprint];
  }
  const match = pending.comments.find((candidate) => isSameComment(candidate, item));
  if (match === undefined) {
    return false;
  }
  record.comments[item.fingerprint] = {
    reviewId: pending.id,
    threadId: null,
    commentId: match.id,
    state: "pending",
    postable: item.digest,
    ...withUrl(match.url),
  };
  return true;
}

export function matchPending(input: MatchInput, outcomes: Outcomes): Planned[] {
  const { pending, record } = input;
  const toPost: Planned[] = [];
  for (const item of input.planned) {
    if (input.settled.has(item)) {
      continue;
    }
    if (pending !== null && alreadyIn(pending, item, record)) {
      outcomes[item.comment.id] = { kind: "alreadyPending" };
      continue;
    }
    toPost.push(item);
  }
  return toPost;
}
