import type { GitHubStatus } from "../../../shared/github-posting";
import type { QueueWatchStatus } from "../../../shared/queue-watch-ipc";
import type { QueueWatchEvery } from "../../../shared/settings";

// The background check's preview scenes (`main/queue-watch/` as the window draws it), as data:
// Settings ▸ Pull requests' row in each state main can report, and the start page's queue with
// Notify me, with the check just turned on, and with rows marked New. `preview.ts`'s
// `seedWatchScene` seeds them.

const MINUTE_MS = 60_000;

/** The check on every 10 minutes on this build, not signed by its developer, three minutes after
 * a check that told nothing. */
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

const GH_READY: GitHubStatus = { tokens: [], gh: { kind: "ready", login: "sam" }, exposedBy: [] };

/** Settings ▸ Pull requests with the check's row in one state. */
export type WatchSettingsScene = {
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
  // Just turned on: macOS has refused the announcement already, no check has finished.
  "settings-watch-waiting": {
    every: "10m",
    status: { ...checkedAgo(0), lastCheck: null },
    github: GH_READY,
  },
  "settings-watch-dock": { every: "10m", status: checkedAgo(3), github: GH_READY },
  // A signed build whose notification macOS showed.
  "settings-watch-banner": {
    every: "5m",
    status: { ...checkedAgo(3), every: "5m", delivery: { kind: "banner" }, developerSigned: true },
    github: GH_READY,
  },
  // A signed build that has not tried yet: macOS asks the first time.
  "settings-watch-ask": {
    every: "10m",
    status: {
      ...checkedAgo(0),
      lastCheck: null,
      delivery: { kind: "untried" },
      developerSigned: true,
    },
    github: GH_READY,
  },
  // A signed build whose notifications the reader turned off.
  "settings-watch-refused": {
    every: "30m",
    status: { ...checkedAgo(12), every: "30m", developerSigned: true },
    github: GH_READY,
  },
  "settings-watch-paused-gh": {
    every: "10m",
    status: { ...checkedAgo(48), paused: "noGh" },
    github: { tokens: [], gh: { kind: "signedOut", why: "none" }, exposedBy: [] },
  },
  "settings-watch-paused-exposed": {
    every: "10m",
    status: { ...checkedAgo(0), paused: "exposed", lastCheck: null },
    github: { tokens: [], gh: { kind: "off" }, exposedBy: ["remote-debugging-port"] },
  },
};

/** The start page's queue: Notify me offered, with or without the reader's command saved (whose
 * line shares the space under the heading), or the check on with two rows marked New, one of them
 * carrying the line of a run of the command. */
export type WatchQueueScene = { kind: "offer"; command: boolean } | { kind: "marked" };

export const WATCH_QUEUE_SCENES: Readonly<Record<string, WatchQueueScene>> = {
  "queue-watch-offer": { kind: "offer", command: false },
  "queue-watch-offer-command": { kind: "offer", command: true },
  "queue-watch-marked": { kind: "marked" },
};

/** The status the marked scene draws: on, checked a moment ago, nothing left unseen, because the
 * window has said seen and kept what was unseen as its marks. */
export const WATCH_MARKED_STATUS: QueueWatchStatus = checkedAgo(1);
