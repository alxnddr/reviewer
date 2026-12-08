import type { GhChoiceRefusal } from "../../../shared/github-posting";
import type { PullRequest } from "../../../shared/pull-request";
import type { ResolvedSettings } from "../../../shared/settings";
import { useGitHubStore } from "../stores/github";
import { usePullRequestFactsStore } from "../stores/pull-request-facts";
import { useReviewQueueStore } from "../stores/review-queue";
import { useReviewStore } from "../stores/review";

// Asking main again how Reviewer reaches GitHub, and acting on the answer: the one way the window
// re-learns its connection after something outside the stores changed it — Settings' Check
// again, Use gh changing, a gh chosen or the choice reset, a `gh auth switch` in a terminal found
// on focus, and main's word that the status changed under it (`IpcEvent.githubConnectionChanged`:
// a post refused because gh's sign-in is gone, a gh gone). Here, not in a store, because it spans three stores and no store reads another
// (`stores/github.ts`): it is the composition that the stores' rule leaves to the edge. Each
// entry is one ask of the GitHub store and then the same follow-up; a surface that changes the
// connection calls an entry here rather than asking the store and following up itself.
//
// **Detected again, not re-read,** for Check again and Use gh: `checkGh` (`github:check-gh`)
// has main find `gh` from scratch, rather than `load`. Main already re-detects when `useGh`
// differs from what it last saw (`main/github/connection.ts`), so `load` would do for a toggle;
// `checkGh` also does for a reader who installed or signed in to `gh` meanwhile, and it is what
// draws "Checking…" in Settings while it runs. Choosing a gh or resetting the choice is main's
// own detection under the new file (`github:choose-gh`, `github:reset-gh`), and the focus re-read
// is `load`, which main answers with gh's sign-in read again once it is five minutes old
// (`main/github/gh/gh.ts`'s `REVERIFY_MS`). Main's word is answered by `load` too: main has read
// the sign-in itself before it says anything.
//
// **What follows a new sign-in.** Every ask answers one question (`stores/github.ts`): is gh now
// signed in as someone it was not — from not signed in, or as another login. When it is, every
// pull request GitHub hid from the old reader is asked again, and so are the open reviews' checks
// against GitHub's diff and what they posted — the same thing adding a token does
// (`settings/GitHubTokens.tsx`). A login found changed on focus also asks again for the open
// review's own pull request, whose facts loaded fine as the old login and may not be what the
// new one sees. And a post refused for the old credential — a sign-in GitHub did not accept,
// nobody to post as — stops saying so on every review the new one can post to
// (`dropCredentialFailures`): its sentence told the reader to fix the connection, which they just
// did. A failure that is not about the credential stays until the next post. Adding a token is
// the same follow-up for its owner (`followAddedToken`). The start screen's review queue, which
// is one login's list, is dropped, and the start screen, which asks for the login gh is signed in
// as, asks for the new one's. Everything else keyed on the connection follows the status by
// itself: Post (`canPost`), the inbox's `inboxWho`, whether the activity may be asked.

/** Forget, on every review the connection main last described can post to, the failures that
 * were about the credential before it. */
function dropOutlivedFailures(): void {
  const { status } = useGitHubStore.getState();
  if (status !== null) {
    useReviewStore.getState().dropCredentialFailures(status);
  }
}

/** Asks again, as whoever gh now signs in as, what an earlier reader was shown, and drops the
 * review queue, which was the old login's (the start screen asks for the new one's). */
function followNewSignIn(): void {
  useReviewQueueStore.getState().forget();
  void usePullRequestFactsStore.getState().refreshFailed();
  void useReviewStore.getState().recheckWithToken(null);
  dropOutlivedFailures();
}

/** A token for `owner` (null: a classic one, every owner) was just added and main's status read
 * again: ask again, with it, about the open reviews it covers and every pull request GitHub would
 * not show before, and forget the failures about the credential it replaces. */
export function followAddedToken(owner: string | null): void {
  void useReviewStore.getState().recheckWithToken(owner);
  void usePullRequestFactsStore.getState().refreshFailed();
  dropOutlivedFailures();
}

/** Have main find the reader's `gh` again, then ask again what a new sign-in can now see. */
export async function recheckGitHubConnection(): Promise<void> {
  if (await useGitHubStore.getState().checkGh()) {
    followNewSignIn();
  }
}

/** Have main show its open dialog for the reader's gh, then ask again what a new sign-in can now
 * see. Answers why main refused the file, or null. */
export async function chooseGitHubGh(): Promise<GhChoiceRefusal | null> {
  const answer = await useGitHubStore.getState().chooseGh();
  if (answer.signedInAnew) {
    followNewSignIn();
  }
  return answer.refused;
}

/** Have main forget the chosen gh and find one again, then ask again what a new sign-in can now
 * see. */
export async function resetGitHubGh(): Promise<void> {
  if (await useGitHubStore.getState().resetGh()) {
    followNewSignIn();
  }
}

/** Ask main for the status again — on focus, and when main says it changed — and when gh is now
 * signed in as someone else, ask again what the old login was shown — `pr`'s facts too, the open
 * review's pull request. */
export async function rereadGitHubSignIn(pr: PullRequest | null): Promise<void> {
  if (!(await useGitHubStore.getState().load())) {
    return;
  }
  followNewSignIn();
  if (pr !== null) {
    // No reviewed commit: `followNewSignIn`'s `refreshFailed` has just asked every failed compare.
    void usePullRequestFactsStore.getState().refresh(pr, null);
  }
}

/** Whether a settings change changed whether main uses the reader's `gh`, so the connection is
 * worth asking again. Only `useGh` can: which gh is run is not a setting but main's own record,
 * changed only through `chooseGitHubGh` and `resetGitHubGh`, which ask again themselves. */
export function ghSettingChanged(before: ResolvedSettings, after: ResolvedSettings): boolean {
  return before.useGh !== after.useGh;
}
