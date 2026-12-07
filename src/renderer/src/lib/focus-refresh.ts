import type { GitHubPullRequestInfo } from "../../../shared/github-ipc";
import type { Loadable } from "../stores/pull-request-facts";
import type { GitHubReader } from "./github-connection";

// Whether the window coming back to the front asks GitHub again about the open review's pull
// request — the one way its facts (the head, and so the overview's "moved" line) refresh while
// a review stays open. The listener is `App.tsx`'s; the decision is here so each refusal has a
// test:
//
//   - **Signed in only.** Without a sign-in GitHub allows sixty requests an hour per network,
//     shared with every other anonymous read the app makes; a reader who flips between windows
//     would spend it on facts that rarely change. Signed in, the allowance is five thousand.
//   - **Only the active session's pull request**, and only a loaded answer: background tabs ask
//     when they are next drawn, and a failed answer is the sign-in's to retry (`refreshFailed`),
//     not every focus's — a refusal from GitHub does not change because the window was clicked.
//   - **Only once the answer is `FOCUS_REFRESH_MS` old.** Never on a timer: a window nobody is
//     looking at asks nothing.

/** How old the facts must be before a return to the window asks again: five minutes. Not under
 * two, because main keeps an answer for a minute (`fresh` asks past that memo, so a shorter
 * interval would spend a request on every alt-tab), and a pull request's head moves on the scale
 * of a push, not seconds. Five matches how long the reader is likely away when they come back
 * from the agent's terminal. */
export const FOCUS_REFRESH_MS = 5 * 60 * 1000;

export function shouldRefreshOnFocus(
  info: Loadable<GitHubPullRequestInfo> | null,
  reader: GitHubReader,
  now: number,
): boolean {
  return (
    reader.kind !== "anonymous" &&
    info?.phase === "loaded" &&
    now - info.fetchedAt >= FOCUS_REFRESH_MS
  );
}
