import type { GitHubStatus } from "../../../shared/github-posting";
import type { QueueWatchStatus } from "../../../shared/queue-watch-ipc";
import type { QueueWatchEvery } from "../../../shared/settings";

const MINUTE_MS = 60_000;

function checkedAgo(minutes: number): QueueWatchStatus {
  return {
    every: "10m",
    paused: null,
    delivery: { kind: "dock" },
    developerSigned: false,
    lastCheck: new Date(Date.now() - minutes * MINUTE_MS).toISOString(),
    unseen: [],
  };
}

const GH_READY: GitHubStatus = { kind: "connected", login: "sam" };

type WatchSettingsScene = {
  every: QueueWatchEvery;
  status: QueueWatchStatus;
  github: GitHubStatus;
};

export const WATCH_SETTINGS_SCENES: Readonly<Record<string, WatchSettingsScene>> = {
  "settings-watch-off": {
    every: "off",
    status: { ...checkedAgo(0), every: "off", lastCheck: null, delivery: { kind: "untried" } },
    github: GH_READY,
  },
  "settings-watch-banner": {
    every: "5m",
    status: { ...checkedAgo(3), every: "5m", delivery: { kind: "banner" }, developerSigned: true },
    github: GH_READY,
  },
  "settings-watch-paused-gh": {
    every: "10m",
    status: { ...checkedAgo(48), paused: "noGh" },
    github: { kind: "signedOut" },
  },
};

type WatchQueueScene = { kind: "offer"; command: boolean } | { kind: "marked" };

export const WATCH_QUEUE_SCENES: Readonly<Record<string, WatchQueueScene>> = {
  "queue-watch-offer": { kind: "offer", command: false },
  "queue-watch-marked": { kind: "marked" },
};

export const WATCH_MARKED_STATUS: QueueWatchStatus = checkedAgo(1);
