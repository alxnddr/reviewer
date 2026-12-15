import { placesOnDiff, remotePath, type RemoteDiffIndex } from "../../shared/diff/remote-diff";
import { commentFingerprint } from "../../shared/fingerprint";
import type { CommitSha } from "../../shared/git";
import {
  POSTED_BODY_MAX,
  postableDigest,
  type GitHubCommentUrl,
  type GitHubDeletePendingRequest,
  type GitHubDeletePendingResponse,
  type GitHubPostedResponse,
  type GitHubPostedState,
  type GitHubPostFailure,
  type GitHubPostOutcome,
  type GitHubPostRecord,
  type GitHubPostRequest,
  type GitHubPostResponse,
  type GitHubPostResult,
  type GitHubSubmitRequest,
  type GitHubSubmitResponse,
  submissionNeedsContent,
} from "../../shared/github-posting";
import { hasPostable, postableComment } from "../../shared/postable-comment";
import { pullRequestLabel, samePullRequest, type PullRequest } from "../../shared/pull-request";
import type { Comment } from "../../shared/review";
import type { Session } from "../../shared/session";
import { createKeyedQueue } from "../pull-request/queue";
import type { GitHubAuth, GitHubClient } from "./client";
import type { DiffChecker } from "./diff-check";
import {
  addPendingThread,
  deletePendingComment,
  startPendingReview,
  submitPendingReview,
} from "./graphql";
import {
  commentState,
  findPendingReview,
  postedReviews,
  type DiffSide,
  type PendingComment,
  type PendingReview,
} from "./pending-read";
import type { PullRequestReader } from "./rest";

// GitHub's secondary limit on creating content is about 80 a minute.
export const PACE_MS = 1000;

export type PostedEntries = GitHubPostRecord["comments"];

export type StoredRecord = { ok: true; record: GitHubPostRecord | null } | { ok: false };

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

export type Poster = {
  post: (request: GitHubPostRequest) => Promise<GitHubPostResponse>;
  submit: (request: GitHubSubmitRequest) => Promise<GitHubSubmitResponse>;
  posted: (sessionId: string) => Promise<GitHubPostedResponse>;
  remove: (request: GitHubDeletePendingRequest) => Promise<GitHubDeletePendingResponse>;
};

type PostableReview = {
  session: Session;
  pr: PullRequest;
  reviewedHead: CommitSha;
  artifactPath: string;
};

function reviewOf(
  session: Session | undefined,
): { ok: true; review: PostableReview } | { ok: false; failure: GitHubPostFailure } {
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

function recordFor(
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

function withCopies(record: GitHubPostRecord, elsewhere: PostedEntries): GitHubPostRecord {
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

function withUrl(url: GitHubCommentUrl | null): { url?: GitHubCommentUrl } {
  return url === null ? {} : { url };
}

// A timeout, network error or 5xx on a write may still have landed: read back before deciding.
function uncertain(failure: GitHubPostFailure): boolean {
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

export type Planned = {
  comment: Comment;
  fingerprint: string;
  path: string;
  side: DiffSide;
  body: string;
  digest: string;
};

function isSameComment(pending: PendingComment, planned: Planned): boolean {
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

const waitFor = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export function createPoster(deps: PostingDeps): Poster {
  const now = deps.now ?? Date.now;
  const pause = deps.pause ?? waitFor;
  const queue = createKeyedQueue();
  const keyOf = (pr: PullRequest): string => pullRequestLabel(pr).toLowerCase();

  const fail = (failure: GitHubPostFailure): { ok: false; failure: GitHubPostFailure } => ({
    ok: false,
    failure,
  });

  const plan = (
    review: PostableReview,
    chosen: readonly Comment[],
    index: RemoteDiffIndex,
    record: GitHubPostRecord,
    outcomes: Record<string, GitHubPostOutcome>,
  ): Planned[] => {
    const options = {
      includeEvidence: deps.includeEvidence(),
      references: {
        kind: "github" as const,
        owner: review.pr.owner,
        repo: review.pr.repo,
        sha: review.reviewedHead,
        absentAtHead: index.absentAtHead,
      },
    };
    const planned: Planned[] = [];
    for (const comment of chosen) {
      const fingerprint = commentFingerprint(comment);
      if (record.comments[fingerprint]?.state === "submitted") {
        outcomes[comment.id] = { kind: "failed", failure: { code: "alreadySubmitted" } };
        continue;
      }
      const path = remotePath(comment, index);
      const body = postableComment(comment, options);
      if (path === null || !placesOnDiff(comment, index.geometry)) {
        outcomes[comment.id] = { kind: "failed", failure: { code: "lineNotInDiff" } };
        continue;
      }
      if (body === null || !hasPostable(comment)) {
        outcomes[comment.id] = { kind: "failed", failure: { code: "notPostable" } };
        continue;
      }
      if (body.length > POSTED_BODY_MAX) {
        outcomes[comment.id] = { kind: "failed", failure: { code: "bodyTooLong" } };
        continue;
      }
      planned.push({
        comment,
        fingerprint,
        path,
        side: sideOf(comment),
        body,
        digest: postableDigest(comment.postable),
      });
    }
    return planned;
  };

  const post = (request: GitHubPostRequest): Promise<GitHubPostResponse> => {
    const found = reviewOf(deps.findSession(request.sessionId));
    if (!found.ok) {
      return Promise.resolve(found);
    }
    const { pr } = found.review;
    return queue([keyOf(pr)], () => postLocked(request));
  };

  const postLocked = async (request: GitHubPostRequest): Promise<GitHubPostResponse> => {
    const found = reviewOf(deps.findSession(request.sessionId));
    if (!found.ok) {
      return found;
    }
    const review = found.review;
    const { session, pr, reviewedHead, artifactPath } = review;
    if (deps.exposedBy().length > 0) {
      return fail({ code: "debuggingEnabled" });
    }

    const chosen: Comment[] = [];
    for (const asked of request.comments) {
      const comment = session.comments.find((candidate) => candidate.id === asked.id);
      if (comment === undefined || !hasPostable(comment)) {
        return fail({ code: "notPostable" });
      }
      if (postableDigest(comment.postable) !== asked.postable) {
        return fail({ code: "changedSinceShown" });
      }
      if (!chosen.includes(comment)) {
        chosen.push(comment);
      }
    }

    const stored = await deps.records.read(artifactPath);
    if (!stored.ok) {
      return fail({ code: "recordUnreadable" });
    }

    const auth = await deps.authFor();
    if (auth === null) {
      return fail({ code: "noToken" });
    }

    const info = await deps.readPullRequest(pr, { fresh: true, auth });
    if (!info.ok) {
      return fail(info.failure);
    }
    if (info.value.head !== reviewedHead && request.acceptHead !== info.value.head) {
      return fail({ code: "headMoved", head: info.value.head });
    }

    const index = await deps.indexAt(pr, reviewedHead, info.value.baseSha, auth);
    if (!index.ok) {
      return fail(index.failure);
    }

    const record = withCopies(
      recordFor(stored.record, pr, reviewedHead),
      await deps.records.elsewhere(artifactPath, pr, reviewedHead),
    );
    const before = JSON.stringify(record);
    const outcomes: Record<string, GitHubPostOutcome> = {};
    const planned = plan(review, chosen, index.value, record, outcomes);

    const finish = async (stoppedBy: GitHubPostFailure | null): Promise<GitHubPostResponse> => {
      if (JSON.stringify(record) !== before) {
        await deps.records.write(artifactPath, record);
      }
      return {
        ok: true,
        value: { outcomes, state: postedStateOf(session.comments, record, null), stoppedBy },
      };
    };

    if (planned.length === 0) {
      return finish(null);
    }

    const lookup = await findPendingReview(deps.client, auth, pr, now());
    if (!lookup.ok) {
      return fail(lookup.failure);
    }
    const [first, ...others] = lookup.value.mine;
    if (others.length > 0 || (first !== undefined && first.commit !== reviewedHead)) {
      return fail({ code: "pendingReviewConflict" });
    }
    if (first !== undefined && !first.complete) {
      return fail({ code: "pendingReviewFull" });
    }
    let pending: PendingReview | null = first ?? null;

    const pendingId = pending?.id ?? null;
    const elsewhere = planned.filter((item) => {
      const recorded = record.comments[item.fingerprint];
      return recorded?.state === "pending" && recorded.reviewId !== pendingId;
    });
    const settled = new Set<Planned>();
    if (elsewhere.length > 0) {
      const ids = [
        ...new Set(elsewhere.map((item) => record.comments[item.fingerprint]?.reviewId ?? "")),
      ];
      const reviews = await postedReviews(deps.client, auth, ids, now());
      for (const item of elsewhere) {
        const recorded = record.comments[item.fingerprint];
        const answer = reviews.ok ? reviews.value.get(recorded?.reviewId ?? "") : undefined;
        if (recorded === undefined || !reviews.ok || answer === undefined) {
          outcomes[item.comment.id] = {
            kind: "failed",
            failure: reviews.ok ? { code: "badResponse", status: null } : reviews.failure,
          };
          settled.add(item);
          continue;
        }
        switch (answer.kind) {
          case "gone":
            delete record.comments[item.fingerprint];
            break;
          case "submitted":
            record.comments[item.fingerprint] = { ...recorded, state: "submitted" };
            outcomes[item.comment.id] = { kind: "failed", failure: { code: "alreadySubmitted" } };
            settled.add(item);
            break;
          case "pending":
            outcomes[item.comment.id] = { kind: "alreadyPending" };
            settled.add(item);
            break;
        }
      }
    }

    const toPost: Planned[] = [];
    for (const item of planned) {
      if (settled.has(item)) {
        continue;
      }
      const recorded = record.comments[item.fingerprint];
      if (pending !== null) {
        const inReview = pending;
        if (recorded !== undefined && recorded.reviewId === inReview.id) {
          if (inReview.comments.some((candidate) => candidate.id === recorded.commentId)) {
            outcomes[item.comment.id] = { kind: "alreadyPending" };
            continue;
          }
          delete record.comments[item.fingerprint];
        }
        const match = inReview.comments.find((candidate) => isSameComment(candidate, item));
        if (match !== undefined) {
          record.comments[item.fingerprint] = {
            reviewId: inReview.id,
            threadId: null,
            commentId: match.id,
            state: "pending",
            postable: item.digest,
            ...withUrl(match.url),
          };
          outcomes[item.comment.id] = { kind: "alreadyPending" };
          continue;
        }
      }
      toPost.push(item);
    }
    if (toPost.length === 0) {
      return finish(null);
    }

    const readBack = async (): Promise<PendingReview | null> => {
      const again = await findPendingReview(deps.client, auth, pr, now());
      // GitHub allows one pending review per reader, so the one read back is the one just started.
      if (!again.ok || again.value.mine.length !== 1) {
        return null;
      }
      const mine = again.value.mine[0] ?? null;
      return mine !== null && mine.commit === reviewedHead && mine.complete ? mine : null;
    };

    if (pending === null) {
      const started = await startPendingReview(
        deps.client,
        auth,
        { pullRequestId: lookup.value.pullRequestId, reviewedHead },
        now(),
      );
      if (started.ok) {
        pending = { id: started.value, commit: reviewedHead, comments: [], complete: true };
      } else {
        const failure = started.failure;
        pending = uncertain(failure) ? await readBack() : null;
        if (pending === null) {
          await finish(null);
          return fail(failure);
        }
      }
    }
    const reviewId = pending.id;

    let stoppedBy: GitHubPostFailure | null = null;
    for (const [position, item] of toPost.entries()) {
      if (stoppedBy !== null) {
        outcomes[item.comment.id] = { kind: "skipped", because: stoppedBy };
        continue;
      }
      if (position > 0) {
        await pause(PACE_MS);
      }
      const added = await addPendingThread(
        deps.client,
        auth,
        {
          reviewId,
          path: item.path,
          side: item.side,
          startLine: item.comment.startLine,
          endLine: item.comment.endLine,
          body: item.body,
        },
        now(),
      );
      if (added.ok) {
        if (added.value.kind === "notInDiff") {
          outcomes[item.comment.id] = { kind: "failed", failure: { code: "lineNotInDiff" } };
          continue;
        }
        record.comments[item.fingerprint] = {
          reviewId,
          threadId: added.value.threadId,
          commentId: added.value.commentId,
          state: added.value.pending ? "pending" : "submitted",
          postable: item.digest,
          ...withUrl(added.value.url),
        };
        // A failure later in the batch must not lose this one.
        await deps.records.write(artifactPath, record);
        if (added.value.pending) {
          outcomes[item.comment.id] = { kind: "posted" };
        } else {
          stoppedBy = { code: "submittedMeanwhile" };
          outcomes[item.comment.id] = { kind: "failed", failure: stoppedBy };
        }
        continue;
      }
      const failure = added.failure;
      if (uncertain(failure)) {
        const after = await readBack();
        const landed =
          after?.id === reviewId
            ? after.comments.find((candidate) => isSameComment(candidate, item))
            : undefined;
        if (landed === undefined) {
          outcomes[item.comment.id] = { kind: "failed", failure };
        } else {
          record.comments[item.fingerprint] = {
            reviewId,
            threadId: null,
            commentId: landed.id,
            state: "pending",
            postable: item.digest,
            ...withUrl(landed.url),
          };
          await deps.records.write(artifactPath, record);
          outcomes[item.comment.id] = { kind: "posted" };
        }
        stoppedBy = failure;
        continue;
      }
      // UNPROCESSABLE, which a no-longer-pending review answers, stops the batch too.
      outcomes[item.comment.id] = { kind: "failed", failure };
      stoppedBy = failure;
    }
    return finish(stoppedBy);
  };

  const submit = (request: GitHubSubmitRequest): Promise<GitHubSubmitResponse> => {
    const found = reviewOf(deps.findSession(request.sessionId));
    if (!found.ok) {
      return Promise.resolve(found);
    }
    return queue([keyOf(found.review.pr)], () => submitLocked(request));
  };

  const submitLocked = async (request: GitHubSubmitRequest): Promise<GitHubSubmitResponse> => {
    const found = reviewOf(deps.findSession(request.sessionId));
    if (!found.ok) {
      return found;
    }
    const review = found.review;
    const { session, pr, reviewedHead, artifactPath } = review;
    if (deps.exposedBy().length > 0) {
      return fail({ code: "debuggingEnabled" });
    }
    if ((await deps.records.read(artifactPath)).ok === false) {
      return fail({ code: "recordUnreadable" });
    }
    const auth = await deps.authFor();
    if (auth === null) {
      return fail({ code: "noToken" });
    }
    const info = await deps.readPullRequest(pr, { fresh: true, auth });
    if (!info.ok) {
      return fail(info.failure);
    }
    if (info.value.head !== reviewedHead && request.acceptHead !== info.value.head) {
      return fail({ code: "headMoved", head: info.value.head });
    }
    const author = info.value.author?.toLowerCase() ?? null;
    if (request.submitAs !== "comment" && author === auth.login.toLowerCase()) {
      return fail({ code: "ownPullRequest" });
    }

    const recordNow = async (): Promise<GitHubPostRecord> => {
      const stored = await deps.records.read(artifactPath);
      return withCopies(
        recordFor(stored.ok ? stored.record : null, pr, reviewedHead),
        await deps.records.elsewhere(artifactPath, pr, reviewedHead),
      );
    };
    let postResult: GitHubPostResult = {
      outcomes: {},
      state: postedStateOf(session.comments, await recordNow(), null),
      stoppedBy: null,
    };
    if (request.comments.length > 0) {
      const posted = await postLocked({
        sessionId: request.sessionId,
        comments: request.comments,
        ...(request.acceptHead === undefined ? {} : { acceptHead: request.acceptHead }),
      });
      if (!posted.ok) {
        return posted;
      }
      postResult = posted.value;
      const unposted = request.comments.some(({ id }) => {
        const outcome = postResult.outcomes[id];
        return outcome?.kind !== "posted" && outcome?.kind !== "alreadyPending";
      });
      if (postResult.stoppedBy !== null || unposted) {
        return {
          ok: true,
          value: {
            post: postResult,
            notSubmitted: postResult.stoppedBy ?? { code: "notAllPosted" },
          },
        };
      }
    }
    const notSubmitted = (failure: GitHubPostFailure): GitHubSubmitResponse => ({
      ok: true,
      value: { post: postResult, notSubmitted: failure },
    });

    const lookup = await findPendingReview(deps.client, auth, pr, now());
    if (!lookup.ok) {
      return notSubmitted(lookup.failure);
    }
    const [first, ...others] = lookup.value.mine;
    if (others.length > 0 || (first !== undefined && first.commit !== reviewedHead)) {
      return notSubmitted({ code: "pendingReviewConflict" });
    }
    const hasComments = first !== undefined && first.comments.length > 0;
    if (submissionNeedsContent(request.submitAs) && !hasComments && request.summary.trim() === "") {
      return notSubmitted({ code: "nothingToSubmit" });
    }
    let reviewId = first?.id ?? null;
    if (reviewId === null) {
      const started = await startPendingReview(
        deps.client,
        auth,
        { pullRequestId: lookup.value.pullRequestId, reviewedHead },
        now(),
      );
      if (!started.ok) {
        return notSubmitted(started.failure);
      }
      reviewId = started.value;
    }

    const submitted = await submitPendingReview(
      deps.client,
      auth,
      { reviewId, submitAs: request.submitAs, summary: request.summary },
      now(),
    );
    if (!submitted.ok) {
      const after = uncertain(submitted.failure)
        ? await postedReviews(deps.client, auth, [reviewId], now())
        : null;
      if (after?.ok !== true || after.value.get(reviewId)?.kind !== "submitted") {
        return notSubmitted(submitted.failure);
      }
    }

    const record = await recordNow();
    const went = new Set(first?.comments.map((comment) => comment.id) ?? []);
    for (const [fingerprint, entry] of Object.entries(record.comments)) {
      if (entry.reviewId !== reviewId || entry.state !== "pending") {
        continue;
      }
      if (went.has(entry.commentId)) {
        record.comments[fingerprint] = { ...entry, state: "submitted" };
      } else if (first?.complete === true) {
        delete record.comments[fingerprint];
      }
    }
    if ((await deps.records.read(artifactPath)).ok) {
      await deps.records.write(artifactPath, record);
    }
    return {
      ok: true,
      value: {
        post: { ...postResult, state: postedStateOf(session.comments, record, null) },
        notSubmitted: null,
      },
    };
  };

  const posted = (sessionId: string): Promise<GitHubPostedResponse> => {
    const found = reviewOf(deps.findSession(sessionId));
    if (!found.ok) {
      return Promise.resolve({ ok: true, value: { comments: {}, unverified: null } });
    }
    const { pr } = found.review;
    return queue([keyOf(pr)], async () => {
      const again = reviewOf(deps.findSession(sessionId));
      if (!again.ok) {
        return { ok: true, value: { comments: {}, unverified: null } };
      }
      const { session, reviewedHead, artifactPath } = again.review;
      const stored = await deps.records.read(artifactPath);
      if (!stored.ok) {
        return { ok: true, value: { comments: {}, unverified: { code: "recordUnreadable" } } };
      }
      const record = withCopies(
        recordFor(stored.record, pr, reviewedHead),
        await deps.records.elsewhere(artifactPath, pr, reviewedHead),
      );
      const reviewIds = [
        ...new Set(
          Object.values(record.comments).flatMap((entry) =>
            entry.state === "pending" ? [entry.reviewId] : [],
          ),
        ),
      ];
      if (reviewIds.length === 0) {
        return { ok: true, value: postedStateOf(session.comments, record, null) };
      }
      const auth = await deps.authFor();
      if (auth === null) {
        return { ok: true, value: postedStateOf(session.comments, record, { code: "noToken" }) };
      }
      const reviews = await postedReviews(deps.client, auth, reviewIds, now());
      if (!reviews.ok) {
        return {
          ok: true,
          value: postedStateOf(session.comments, record, reviews.failure),
        };
      }
      const before = JSON.stringify(record);
      for (const [fingerprint, entry] of Object.entries(record.comments)) {
        if (entry.state !== "pending") {
          continue;
        }
        const review = reviews.value.get(entry.reviewId);
        if (review === undefined) {
          continue;
        }
        switch (review.kind) {
          case "gone":
            delete record.comments[fingerprint];
            break;
          case "submitted":
            record.comments[fingerprint] = { ...entry, state: "submitted" };
            break;
          case "pending":
            if (review.complete && !review.commentIds.has(entry.commentId)) {
              delete record.comments[fingerprint];
            }
            break;
        }
      }
      if (JSON.stringify(record) !== before) {
        await deps.records.write(artifactPath, record);
      }
      return { ok: true, value: postedStateOf(session.comments, record, null) };
    });
  };

  const remove = (request: GitHubDeletePendingRequest): Promise<GitHubDeletePendingResponse> => {
    const found = reviewOf(deps.findSession(request.sessionId));
    if (!found.ok) {
      return Promise.resolve(found);
    }
    const { pr } = found.review;
    return queue([keyOf(pr)], async () => {
      const again = reviewOf(deps.findSession(request.sessionId));
      if (!again.ok) {
        return again;
      }
      if (deps.exposedBy().length > 0) {
        return fail({ code: "debuggingEnabled" });
      }
      const { session, reviewedHead, artifactPath } = again.review;
      const comment = session.comments.find((candidate) => candidate.id === request.commentId);
      const stored = await deps.records.read(artifactPath);
      if (!stored.ok) {
        return fail({ code: "recordUnreadable" });
      }
      const record = withCopies(
        recordFor(stored.record, pr, reviewedHead),
        await deps.records.elsewhere(artifactPath, pr, reviewedHead),
      );
      const fingerprint = comment === undefined ? null : commentFingerprint(comment);
      const entry = fingerprint === null ? undefined : record.comments[fingerprint];
      if (fingerprint === null || entry === undefined || entry.state !== "pending") {
        return fail({ code: "notPending" });
      }
      const auth = await deps.authFor();
      if (auth === null) {
        return fail({ code: "noToken" });
      }
      const state = await commentState(deps.client, auth, entry.commentId, now());
      if (!state.ok) {
        return fail(state.failure);
      }
      switch (state.value) {
        case "gone":
          break;
        case "notPendingMine":
          record.comments[fingerprint] = { ...entry, state: "submitted" };
          await deps.records.write(artifactPath, record);
          return fail({ code: "notPending" });
        case "pendingMine": {
          const deleted = await deletePendingComment(deps.client, auth, entry.commentId, now());
          if (!deleted.ok) {
            return fail(deleted.failure);
          }
          break;
        }
      }
      delete record.comments[fingerprint];
      await deps.records.write(artifactPath, record);
      return { ok: true, value: postedStateOf(session.comments, record, null) };
    });
  };

  return { post, submit, posted, remove };
}
