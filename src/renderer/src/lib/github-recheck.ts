import type { PullRequest } from "../../../shared/pull-request";
import { useGitHubStore } from "../stores/github";
import { usePullRequestFactsStore } from "../stores/pull-request-facts";
import { useReviewStore } from "../stores/review";

// Asking main again how Reviewer reaches GitHub, and acting on the answer: on focus, when Settings
// opens, and on main's word that the status changed under it (`IpcEvent.githubConnectionChanged`:
// a post refused because gh's sign-in is gone, a gh gone). Here, not in a store, because it spans
// three stores and no store reads another (`stores/github.ts`).
//
// **What follows a new sign-in.** When gh is now signed in as someone it was not — from not signed
// in, or as another login — every pull request GitHub hid from the old reader is asked again, and
// so are the open reviews' checks against GitHub's diff and what they posted; the open review's
// own pull request too, whose facts loaded fine as the old login. A post refused for the old
// credential stops saying so on every review the new one can post to (`dropCredentialFailures`).
// The start screen's review queue is kept by login and follows the status by itself; it is
// deliberately not touched here (`stores/review-queue.ts` says why).

/** Ask main for the status again, and when gh is now signed in as someone else, ask again what
 * the old login was shown — `pr`'s facts too, the open review's pull request. */
export async function rereadGitHubSignIn(pr: PullRequest | null): Promise<void> {
  if (!(await useGitHubStore.getState().load())) {
    return;
  }
  void usePullRequestFactsStore.getState().refreshFailed();
  void useReviewStore.getState().recheckWithToken(null);
  const { status } = useGitHubStore.getState();
  if (status !== null) {
    useReviewStore.getState().dropCredentialFailures(status);
  }
  if (pr !== null) {
    // No reviewed commit: `refreshFailed` has just asked every failed compare.
    void usePullRequestFactsStore.getState().refresh(pr, null);
  }
}
