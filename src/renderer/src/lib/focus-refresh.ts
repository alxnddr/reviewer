import type { PullRequestFacts } from "../stores/pull-request-facts";
import type { GitHubReader } from "./github-connection";

// Whether the window coming back to the front asks GitHub again about the open review's pull
// request — the one way its facts (the head, and so the overview's "moved" line) and what is
// happening on it (checks, reviews, conversations) refresh while a review stays open. The store's
// `refresh` asks both parts together, the activity only when it was asked before, and then the
// compare the overview's callout is drawn from when that one failed; the listener is `App.tsx`'s;
// the decision is here so each refusal has a test:
//
//   - **Signed in only.** Without a sign-in GitHub allows sixty requests an hour per network,
//     shared with every other anonymous read the app makes; a reader who flips between windows
//     would spend it on facts that rarely change. Signed in, the allowance is five thousand.
//   - **Only the active session's pull request**, and only once its own answer has loaded:
//     background tabs ask when they are next drawn, and a failed info is the sign-in's to retry
//     (`refreshFailed`), not every focus's — a refusal from GitHub does not change because the
//     window was clicked. A failed compare rides along with a refresh this allows, under the same
//     clock: it is one pair of commits, and without it the callout says only that the head moved.
//   - **Only once the oldest loaded part is `FOCUS_REFRESH_MS` old.** The checks and reviews move
//     faster than the title, so an activity answer older than the pull request's own — a refresh
//     of it that failed while the other landed — makes the pair due on its own clock. Never on a
//     timer: a window nobody is looking at asks nothing.

/** How old the facts must be before a return to the window asks again: five minutes. Not under
 * two, because main keeps an answer for a minute (`fresh` asks past that memo, so a shorter
 * interval would spend a request on every alt-tab), and a pull request's head moves on the scale
 * of a push, not seconds. Five matches how long the reader is likely away when they come back
 * from the agent's terminal. */
export const FOCUS_REFRESH_MS = 5 * 60 * 1000;

export function shouldRefreshOnFocus(
  facts: PullRequestFacts | null,
  reader: GitHubReader,
  now: number,
): boolean {
  if (reader.kind === "anonymous" || facts?.info.phase !== "loaded") {
    return false;
  }
  const oldest =
    facts.activity.phase === "loaded"
      ? Math.min(facts.info.fetchedAt, facts.activity.fetchedAt)
      : facts.info.fetchedAt;
  return now - oldest >= FOCUS_REFRESH_MS;
}
