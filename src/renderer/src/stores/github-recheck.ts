import type { PullRequest } from "../../../shared/pull-request";
import { useGitHubStore } from "./github";
import { usePullRequestFactsStore } from "./pull-request-facts";
import { useReviewStore } from "./review";

export async function rereadGitHubSignIn(pr: PullRequest | null): Promise<void> {
  if (!(await useGitHubStore.getState().load())) {
    return;
  }
  void usePullRequestFactsStore.getState().refreshFailed();
  void useReviewStore.getState().recheckPullRequests();
  const { status } = useGitHubStore.getState();
  if (status !== null) {
    useReviewStore.getState().dropCredentialFailures(status);
  }
  if (pr !== null) {
    void usePullRequestFactsStore.getState().refresh(pr, null);
  }
}
