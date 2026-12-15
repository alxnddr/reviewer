import { GitHubFailure } from "../../../shared/github-ipc";
import type { GitHubPostFailure } from "../../../shared/github-posting";
import type { SessionId } from "../../../shared/session";
import { usePullRequestFactsStore } from "../stores/pull-request-facts";
import { useReviewStore } from "../stores/review";
import { githubUncheckedReason } from "./github-failure-message";

// The reader's Refresh of a review's pull request: the pull request block's button and View ▸
// Refresh from GitHub (⌘R) both end here, so the two ask the same things. Everything the window
// shows about the pull request is asked again, past main's memo and whatever the focus clock says:
// GitHub's info, activity and the compare the moved callout is drawn from (the facts store), and
// where the review's comments stand and the check against GitHub's diff (the review store).

/** A failure of the comments' half the line can word: GitHub's own, not one about the record. */
function asGitHubFailure(failure: GitHubPostFailure | null): GitHubFailure | null {
  const parsed = GitHubFailure.safeParse(failure);
  return parsed.success ? parsed.data : null;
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

/** The one quiet line a failed Refresh leaves under the pull request's name. */
export function refreshFailureLine(failure: GitHubFailure): string {
  return `Couldn't refresh from GitHub: ${githubUncheckedReason(failure)}.`;
}
