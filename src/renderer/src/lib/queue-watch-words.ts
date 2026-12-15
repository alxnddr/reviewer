import type { QueueWatchPaused } from "../../../shared/queue-watch-ipc";
import type { QueueWatchEvery } from "../../../shared/settings";
import { GITHUB_SETTINGS_PLACE } from "./github-failure-message";
import type { QueueWatchDelivery } from "./queue-watch-row";

export type WatchEvery = Exclude<QueueWatchEvery, "off">;

export const NOTIFY_ME_EVERY: WatchEvery = "10m";

export function everyPhrase(every: WatchEvery): string {
  switch (every) {
    case "5m":
      return "every 5 minutes";
    case "10m":
      return "every 10 minutes";
    case "30m":
      return "every 30 minutes";
  }
}

export function deliverySentence(delivery: QueueWatchDelivery): string {
  switch (delivery) {
    case "banner":
      return "When a pull request needs your review, macOS shows a notification, without a sound.";
    case "askFirst":
      return "When a pull request needs your review, macOS shows a notification, without a sound. The first time, macOS asks you to allow them.";
    case "dockUnsigned":
      return "When a pull request needs your review, Reviewer's Dock icon bounces once and the start page marks it New. macOS doesn't show notifications from this copy of Reviewer, because it isn't signed by its developer.";
    case "dockRefused":
      return "macOS isn't showing Reviewer's notifications. Allow them in System Settings ▸ Notifications ▸ Reviewer. Until then, Reviewer's Dock icon bounces once and the start page marks the pull request New.";
  }
}

export function pausedSentence(why: QueueWatchPaused): string {
  switch (why) {
    case "noGh":
      return `Not checking, because gh isn't connected. ${GITHUB_SETTINGS_PLACE} says how to connect it.`;
    case "exposed":
      return `Checks are off for this run of Reviewer. ${GITHUB_SETTINGS_PLACE} says why.`;
  }
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function count(n: number, unit: string): string {
  return n === 1 ? `1 ${unit}` : `${n} ${unit}s`;
}

export function lastCheckSentence(lastCheck: string | null, now: Date): string {
  if (lastCheck === null) {
    return "Reviewer hasn't heard back from GitHub yet.";
  }
  const ago = now.getTime() - new Date(lastCheck).getTime();
  if (Number.isNaN(ago) || ago < MINUTE_MS) {
    return "Last checked just now.";
  }
  if (ago < HOUR_MS) {
    return `Last checked ${count(Math.floor(ago / MINUTE_MS), "minute")} ago.`;
  }
  if (ago < DAY_MS) {
    return `Last checked ${count(Math.floor(ago / HOUR_MS), "hour")} ago.`;
  }
  return `Last checked ${count(Math.floor(ago / DAY_MS), "day")} ago.`;
}

export const NOTIFY_ME = "Notify me";

export const NOTIFY_ME_HINT = `Checks GitHub ${everyPhrase(NOTIFY_ME_EVERY)} while Reviewer is running, and tells you when a pull request needs your review.`;

export function turnedOnSentence(every: WatchEvery, delivery: QueueWatchDelivery): string {
  switch (delivery) {
    case "banner":
    case "askFirst":
      return `Reviewer now checks ${everyPhrase(every)} and shows a notification when a pull request needs your review.`;
    case "dockUnsigned":
    case "dockRefused":
      return `Reviewer now checks ${everyPhrase(every)}. When a pull request needs your review, the Dock icon bounces and its row is marked New here.`;
  }
}

export const NEW_MARK = "New";
export const NEW_MARK_HINT = "Started needing your review since you last looked here.";
