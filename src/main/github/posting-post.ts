import type {
  GitHubPostFailure,
  GitHubPostRecord,
  GitHubPostRequest,
  GitHubPostResponse,
} from "../../shared/github-posting";
import type { GitHubAuth } from "./client";
import { addPendingThread, startPendingReview } from "./graphql";
import { findPendingReview, postedReviews, type PendingReview } from "./pending-read";
import {
  connect,
  onlyPendingAt,
  openForWrite,
  recordWithCopies,
  type PosterContext,
} from "./posting-context";
import {
  chosenComments,
  isSameComment,
  matchPending,
  plan,
  uncertain,
  type Outcomes,
  type Planned,
} from "./posting-plan";
import { fail, postedStateOf, withUrl, type PostableReview, type Refused } from "./posting-record";

// GitHub's secondary limit on creating content is about 80 a minute.
export const PACE_MS = 1000;

type PostRun = {
  context: PosterContext;
  review: PostableReview;
  auth: GitHubAuth;
  record: GitHubPostRecord;
  before: string;
  outcomes: Outcomes;
};

async function finish(
  run: PostRun,
  stoppedBy: GitHubPostFailure | null,
): Promise<GitHubPostResponse> {
  const { review, record, outcomes } = run;
  if (JSON.stringify(record) !== run.before) {
    await run.context.deps.records.write(review.artifactPath, record);
  }
  return {
    ok: true,
    value: { outcomes, state: postedStateOf(review.session.comments, record, null), stoppedBy },
  };
}

async function readBack(run: PostRun): Promise<PendingReview | null> {
  const { context, auth, review } = run;
  const found = await findPendingReview(context.deps.client, auth, review.pr, context.now());
  // GitHub allows one pending review per reader, so the one read back is the one just started.
  if (!found.ok || found.value.mine.length !== 1) {
    return null;
  }
  const mine = found.value.mine[0] ?? null;
  return mine !== null && mine.commit === review.reviewedHead && mine.complete ? mine : null;
}

function recordedElsewhere(
  run: PostRun,
  planned: readonly Planned[],
  pendingId: string | null,
): Planned[] {
  return planned.filter((item) => {
    const recorded = run.record.comments[item.fingerprint];
    return recorded?.state === "pending" && recorded.reviewId !== pendingId;
  });
}

async function settleElsewhere(
  run: PostRun,
  planned: readonly Planned[],
  pendingId: string | null,
): Promise<Set<Planned>> {
  const { context, record, outcomes } = run;
  const elsewhere = recordedElsewhere(run, planned, pendingId);
  const settled = new Set<Planned>();
  if (elsewhere.length === 0) {
    return settled;
  }
  const ids = [
    ...new Set(elsewhere.map((item) => record.comments[item.fingerprint]?.reviewId ?? "")),
  ];
  const reviews = await postedReviews(context.deps.client, run.auth, ids, context.now());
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
  return settled;
}

async function ensurePending(
  run: PostRun,
  pending: PendingReview | null,
  pullRequestId: string,
): Promise<{ ok: true; pending: PendingReview } | Refused> {
  if (pending !== null) {
    return { ok: true, pending };
  }
  const { context, review } = run;
  const { reviewedHead } = review;
  const started = await startPendingReview(
    context.deps.client,
    run.auth,
    { pullRequestId, reviewedHead },
    context.now(),
  );
  if (started.ok) {
    return {
      ok: true,
      pending: { id: started.value, commit: reviewedHead, comments: [], complete: true },
    };
  }
  const found = uncertain(started.failure) ? await readBack(run) : null;
  return found === null ? fail(started.failure) : { ok: true, pending: found };
}

async function recoverLost(
  run: PostRun,
  reviewId: string,
  item: Planned,
  failure: GitHubPostFailure,
): Promise<void> {
  const after = await readBack(run);
  const landed =
    after?.id === reviewId
      ? after.comments.find((candidate) => isSameComment(candidate, item))
      : undefined;
  if (landed === undefined) {
    run.outcomes[item.comment.id] = { kind: "failed", failure };
    return;
  }
  run.record.comments[item.fingerprint] = {
    reviewId,
    threadId: null,
    commentId: landed.id,
    state: "pending",
    postable: item.digest,
    ...withUrl(landed.url),
  };
  await run.context.deps.records.write(run.review.artifactPath, run.record);
  run.outcomes[item.comment.id] = { kind: "posted" };
}

async function postOne(
  run: PostRun,
  reviewId: string,
  item: Planned,
): Promise<GitHubPostFailure | null> {
  const { context, record, outcomes } = run;
  const { comment } = item;
  const added = await addPendingThread(
    context.deps.client,
    run.auth,
    {
      reviewId,
      path: item.path,
      side: item.side,
      startLine: comment.startLine,
      endLine: comment.endLine,
      body: item.body,
    },
    context.now(),
  );
  if (!added.ok) {
    if (uncertain(added.failure)) {
      await recoverLost(run, reviewId, item, added.failure);
      return added.failure;
    }
    // UNPROCESSABLE, which a no-longer-pending review answers, stops the batch too.
    outcomes[comment.id] = { kind: "failed", failure: added.failure };
    return added.failure;
  }
  const thread = added.value;
  if (thread.kind === "notInDiff") {
    outcomes[comment.id] = { kind: "failed", failure: { code: "lineNotInDiff" } };
    return null;
  }
  record.comments[item.fingerprint] = {
    reviewId,
    threadId: thread.threadId,
    commentId: thread.commentId,
    state: thread.pending ? "pending" : "submitted",
    postable: item.digest,
    ...withUrl(thread.url),
  };
  // A failure later in the batch must not lose this one.
  await context.deps.records.write(run.review.artifactPath, record);
  if (thread.pending) {
    outcomes[comment.id] = { kind: "posted" };
    return null;
  }
  const stoppedBy: GitHubPostFailure = { code: "submittedMeanwhile" };
  outcomes[comment.id] = { kind: "failed", failure: stoppedBy };
  return stoppedBy;
}

async function postThreads(
  run: PostRun,
  reviewId: string,
  toPost: readonly Planned[],
): Promise<GitHubPostFailure | null> {
  let stoppedBy: GitHubPostFailure | null = null;
  for (const [position, item] of toPost.entries()) {
    if (stoppedBy !== null) {
      run.outcomes[item.comment.id] = { kind: "skipped", because: stoppedBy };
      continue;
    }
    if (position > 0) {
      await run.context.pause(PACE_MS);
    }
    stoppedBy = await postOne(run, reviewId, item);
  }
  return stoppedBy;
}

async function postPlanned(run: PostRun, planned: readonly Planned[]): Promise<GitHubPostResponse> {
  const { context, review } = run;
  const lookup = await findPendingReview(context.deps.client, run.auth, review.pr, context.now());
  if (!lookup.ok) {
    return fail(lookup.failure);
  }
  const atHead = onlyPendingAt(lookup.value.mine, review.reviewedHead);
  if (!atHead.ok) {
    return atHead;
  }
  if (atHead.pending !== null && !atHead.pending.complete) {
    return fail({ code: "pendingReviewFull" });
  }
  const settled = await settleElsewhere(run, planned, atHead.pending?.id ?? null);
  const toPost = matchPending(
    { planned, settled, pending: atHead.pending, record: run.record },
    run.outcomes,
  );
  if (toPost.length === 0) {
    return finish(run, null);
  }
  const pending = await ensurePending(run, atHead.pending, lookup.value.pullRequestId);
  if (!pending.ok) {
    await finish(run, null);
    return pending;
  }
  return finish(run, await postThreads(run, pending.pending.id, toPost));
}

export async function postLocked(
  context: PosterContext,
  request: GitHubPostRequest,
): Promise<GitHubPostResponse> {
  const found = openForWrite(context, request.sessionId);
  if (!found.ok) {
    return found;
  }
  const { review } = found;
  const chosen = chosenComments(review.session.comments, request.comments);
  if (!chosen.ok) {
    return chosen;
  }
  const connected = await connect(context, review, request.acceptHead);
  if (!connected.ok) {
    return connected;
  }
  const { stored, auth, info } = connected.value;
  const index = await context.deps.indexAt(review.pr, review.reviewedHead, info.baseSha, auth);
  if (!index.ok) {
    return fail(index.failure);
  }
  const record = await recordWithCopies(context, review, stored);
  const run: PostRun = {
    context,
    review,
    auth,
    record,
    before: JSON.stringify(record),
    outcomes: {},
  };
  const planned = plan(
    {
      review,
      chosen: chosen.chosen,
      index: index.value,
      record,
      includeEvidence: context.deps.includeEvidence(),
    },
    run.outcomes,
  );
  return planned.length === 0 ? finish(run, null) : postPlanned(run, planned);
}
