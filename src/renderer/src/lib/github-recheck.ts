import type { ResolvedSettings } from "../../../shared/settings";
import { useGitHubStore } from "../stores/github";
import { usePullRequestFactsStore } from "../stores/pull-request-facts";
import { useReviewStore } from "../stores/review";

// Asking main again how Reviewer reaches GitHub, and acting on the answer: the one way the window
// re-learns its connection after something outside the stores changed it — Settings' Check
// again, the gh settings changing, a path to gh chosen. Here, not in a store, because it spans
// three stores and no store reads another (`stores/github.ts`): it is the composition that the
// stores' rule leaves to the edge.
//
// **Detected again, not re-read.** It runs `checkGh` (`github:check-gh`), which has main find
// `gh` from scratch, rather than `load`. Main already re-detects when `useGh` or `ghPath`
// differs from what it last saw (`main/github/connection.ts`), so `load` would do for a toggle;
// `checkGh` also does for a reader who installed or signed in to `gh` meanwhile, and it is what
// draws "Checking…" in Settings while it runs.
//
// **What follows a new sign-in.** When `gh` went from not ready to ready, every pull request
// GitHub hid from a stranger is asked again, and so are the open reviews' checks against
// GitHub's diff — the same thing adding a token does (`settings/GitHubTokens.tsx`). Everything
// else keyed on the connection follows the status by itself: Post (`canPost`), the inbox's
// `inboxWho`, whether the activity may be asked.

/** Have main find the reader's `gh` again, then ask again what a new sign-in can now see. */
export async function recheckGitHubConnection(): Promise<void> {
  const signedIn = await useGitHubStore.getState().checkGh();
  if (signedIn) {
    void usePullRequestFactsStore.getState().refreshFailed();
    void useReviewStore.getState().recheckWithToken(null);
  }
}

/** Whether a settings change changed whether main uses the reader's `gh`, so the connection is
 * worth asking again. Only `useGh` is compared: the row that sets `ghPath` asks again itself,
 * with `recheckGitHubConnection`, once a path is set. */
export function ghSettingChanged(before: ResolvedSettings, after: ResolvedSettings): boolean {
  return before.useGh !== after.useGh;
}
