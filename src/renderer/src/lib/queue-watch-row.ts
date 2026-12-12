import type { GitHubStatus } from "../../../shared/github-posting";
import type { QueueWatchPaused, QueueWatchStatus } from "../../../shared/queue-watch-ipc";
import type { QueueWatchEvery } from "../../../shared/settings";

// The state of Settings ▸ Pull requests' "Check for new review requests"
// (`components/settings/QueueWatchRow.tsx`), decided here from the reader's choice, what main
// reports and how the window reaches GitHub, so each line the row can say has a test and the
// component only draws one.
//
// The states, by what the reader needs to know in each:
//
//   - `off`: nothing to say under the choice; the sentence above it says what On would do.
//   - `waiting`: chosen, and main has not answered the window yet. A frame or two at launch; the
//     row says nothing rather than guess.
//   - `paused`: chosen, and no check runs: gh is not connected (the check asks only as the
//     reader's gh), or this run of Reviewer is exposed to another program. Each with its way out.
//   - `on`: how the reader will be told (`delivery`), and when a check last finished.
//
// **Paused is read from both sides.** Main says `noGh` only after a check found nobody to ask as,
// so in the moment after the reader chooses an interval with gh signed out, main's status says
// nothing is wrong yet, and after they connect gh it says `noGh` until the next check. The window
// knows whether gh is connected now (`stores/github.ts`), so that question is the window's once it
// has an answer, and main's only before. Exposure from either. The GitHub status arrives as an
// argument: the row reads both stores and this decides.
//
// **How the reader is told is decided by the build first.** macOS refuses a notification from a
// build not signed by its developer, within milliseconds and without asking the reader
// (`main/queue-watch/tell.ts`), and its refusal reads the same as a reader who said no. So an
// unsigned build is the Dock whatever macOS has answered (bar a banner it did show, which would
// mean the build is signed after all), and only a signed build tells "macOS will ask" apart from
// "you turned them off".

/** How a told check reaches the reader on this build, as the row words it:
 *
 * - `banner`: macOS showed one this launch.
 * - `askFirst`: a signed build that has not tried yet; macOS asks the first time.
 * - `dockUnsigned`: this build cannot show one; the Dock icon bounces instead.
 * - `dockRefused`: a signed build whose notifications macOS refused; the reader can allow them. */
export type QueueWatchDelivery = "banner" | "askFirst" | "dockUnsigned" | "dockRefused";

export function deliveryOf(
  status: Pick<QueueWatchStatus, "delivery" | "developerSigned">,
): QueueWatchDelivery {
  switch (status.delivery.kind) {
    case "banner":
      return "banner";
    case "untried":
      return status.developerSigned ? "askFirst" : "dockUnsigned";
    case "dock":
      return status.developerSigned ? "dockRefused" : "dockUnsigned";
  }
}

export type QueueWatchRowState =
  | { kind: "off" }
  | { kind: "waiting" }
  | { kind: "paused"; why: QueueWatchPaused }
  | { kind: "on"; delivery: QueueWatchDelivery; lastCheck: string | null };

export type QueueWatchRowInput = {
  /** The reader's choice, as the settings store resolves it. */
  every: QueueWatchEvery;
  /** What main reports, or null before it has answered. */
  status: QueueWatchStatus | null;
  /** How the window reaches GitHub, or null before main has said. */
  github: GitHubStatus | null;
};

export function queueWatchRowState({
  every,
  status,
  github,
}: QueueWatchRowInput): QueueWatchRowState {
  if (every === "off") {
    return { kind: "off" };
  }
  const paused = pausedBy(status, github);
  if (paused !== null) {
    return { kind: "paused", why: paused };
  }
  if (status === null) {
    return { kind: "waiting" };
  }
  return { kind: "on", delivery: deliveryOf(status), lastCheck: status.lastCheck };
}

/** Why no check runs. Exposure first, from either side, since an exposed run does not run gh at
 * all and "connect gh" would send the reader the wrong way. Whether gh is connected, from the
 * window's GitHub status once it has one: main's `noGh` is what its last check found, and after
 * the reader connects gh it stays until the next check, up to half an hour later, while Settings ▸
 * GitHub already says connected. */
function pausedBy(
  status: QueueWatchStatus | null,
  github: GitHubStatus | null,
): QueueWatchPaused | null {
  if (status?.paused === "exposed" || (github !== null && github.exposedBy.length > 0)) {
    return "exposed";
  }
  const ghReady = github === null ? status?.paused !== "noGh" : github.gh.kind === "ready";
  return ghReady ? null : "noGh";
}
