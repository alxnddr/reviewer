import type { GitHubStatus } from "../../../shared/github-posting";
import type { QueueWatchPaused, QueueWatchStatus } from "../../../shared/queue-watch-ipc";
import type { QueueWatchEvery } from "../../../shared/settings";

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
  every: QueueWatchEvery;
  status: QueueWatchStatus | null;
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

function pausedBy(
  status: QueueWatchStatus | null,
  github: GitHubStatus | null,
): QueueWatchPaused | null {
  if (status?.paused === "exposed" || github?.kind === "exposed") {
    return "exposed";
  }
  const ghReady = github === null ? status?.paused !== "noGh" : github.kind === "connected";
  return ghReady ? null : "noGh";
}
