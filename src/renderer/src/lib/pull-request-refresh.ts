import type { GitHubFailure } from "../../../shared/github-ipc";
import type { GitHubPostFailure } from "../../../shared/github-posting";
import type { SessionId } from "../../../shared/session";
import { usePullRequestFactsStore } from "../stores/pull-request-facts";
import { useReviewStore } from "../stores/review";
import { githubUncheckedReason } from "./github-failure-message";

function asGitHubFailure(failure: GitHubPostFailure | null): GitHubFailure | null {
  if (failure === null) {
    return null;
  }
  switch (failure.code) {
    case "noToken":
    case "rateLimited":
    case "notFound":
    case "unauthorized":
    case "forbidden":
    case "unprocessable":
    case "tooLarge":
    case "unavailable":
    case "timeout":
    case "network":
    case "badResponse":
    case "unexpected":
      return failure;
    case "headMoved":
    case "pendingReviewConflict":
    case "lineNotInDiff":
    case "notPullRequest":
    case "notPostable":
    case "changedSinceShown":
    case "alreadySubmitted":
    case "notPending":
    case "noRecord":
    case "recordUnreadable":
    case "debuggingEnabled":
    case "pendingReviewFull":
    case "bodyTooLong":
    case "submittedMeanwhile":
    case "ownPullRequest":
    case "nothingToSubmit":
    case "notAllPosted":
      return null;
  }
}

export async function refreshPullRequest(sessionId: SessionId): Promise<void> {
  const origin = useReviewStore.getState().sessions[sessionId]?.reviewOrigin ?? null;
  if (origin?.pr == null) {
    return;
  }
  await usePullRequestFactsStore
    .getState()
    .refreshByReader(origin.pr, origin.reviewedHead, async () =>
      asGitHubFailure(await useReviewStore.getState().recheckGitHub(sessionId)),
    );
}

export function refreshFailureLine(failure: GitHubFailure): string {
  return `Couldn't refresh from GitHub: ${githubUncheckedReason(failure)}.`;
}
