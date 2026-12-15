import type {
  GitHubDeletePendingRequest,
  GitHubDeletePendingResponse,
  GitHubPostedResponse,
  GitHubPostRequest,
  GitHubPostResponse,
  GitHubSubmitRequest,
  GitHubSubmitResponse,
} from "../../shared/github-posting";
import { pullRequestLabel, type PullRequest } from "../../shared/pull-request";
import { createKeyedQueue } from "../pull-request/queue";
import { submitPendingReview } from "./graphql";
import type { PostingDeps, PosterContext } from "./posting-context";
import { NOTHING_POSTED, readPosted, removeLocked } from "./posting-pending";
import { postLocked } from "./posting-post";
import { reviewOf, type Refused } from "./posting-record";
import {
  landedAnyway,
  notSubmitted,
  prepareSubmission,
  recordSubmission,
  submissionTarget,
} from "./posting-submit";

export type Poster = {
  post: (request: GitHubPostRequest) => Promise<GitHubPostResponse>;
  submit: (request: GitHubSubmitRequest) => Promise<GitHubSubmitResponse>;
  posted: (sessionId: string) => Promise<GitHubPostedResponse>;
  remove: (request: GitHubDeletePendingRequest) => Promise<GitHubDeletePendingResponse>;
};

const waitFor = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const refused = (answer: Refused): Refused => answer;

export function createPoster(deps: PostingDeps): Poster {
  const context: PosterContext = { deps, now: deps.now ?? Date.now, pause: deps.pause ?? waitFor };
  const queue = createKeyedQueue();
  const onReview = <T>(
    sessionId: string,
    absent: (answer: Refused) => T,
    task: (pr: PullRequest) => Promise<T>,
  ): Promise<T> => {
    const found = reviewOf(deps.findSession(sessionId));
    if (!found.ok) {
      return Promise.resolve(absent(found));
    }
    const { pr } = found.review;
    return queue([pullRequestLabel(pr).toLowerCase()], () => task(pr));
  };

  const submitLocked = async (request: GitHubSubmitRequest): Promise<GitHubSubmitResponse> => {
    const start = await prepareSubmission(context, request);
    if (start.kind === "answered") {
      return start.answer;
    }
    const { ready } = start;
    const target = await submissionTarget(context, ready, request);
    if (!target.ok) {
      return notSubmitted(ready.post, target.failure);
    }
    const { reviewId } = target;
    const { submitAs, summary } = request;
    const answer = await submitPendingReview(
      deps.client,
      ready.auth,
      { reviewId, submitAs, summary },
      context.now(),
    );
    if (!answer.ok && !(await landedAnyway(context, ready.auth, reviewId, answer.failure))) {
      return notSubmitted(ready.post, answer.failure);
    }
    return recordSubmission(context, ready, target);
  };

  const submit = (request: GitHubSubmitRequest): Promise<GitHubSubmitResponse> =>
    onReview(request.sessionId, refused, () => submitLocked(request));

  return {
    post: (request) => onReview(request.sessionId, refused, () => postLocked(context, request)),
    submit,
    posted: (sessionId) =>
      onReview(
        sessionId,
        () => NOTHING_POSTED,
        (pr) => readPosted(context, sessionId, pr),
      ),
    remove: (request) =>
      onReview(request.sessionId, refused, (pr) => removeLocked(context, request, pr)),
  };
}
