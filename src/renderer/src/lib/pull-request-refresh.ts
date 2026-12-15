import { GitHubFailure } from "../../../shared/github-ipc";
import type { GitHubPostFailure } from "../../../shared/github-posting";
import type { SessionId } from "../../../shared/session";
import { usePullRequestFactsStore } from "../stores/pull-request-facts";
import { useReviewStore } from "../stores/review";
import { githubUncheckedReason } from "./github-failure-message";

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

export function refreshFailureLine(failure: GitHubFailure): string {
  return `Couldn't refresh from GitHub: ${githubUncheckedReason(failure)}.`;
}
