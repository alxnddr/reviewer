import type { QueueWatchPaused } from "../../../shared/queue-watch-ipc";
import type { QueueWatchEvery } from "../../../shared/settings";
import { GITHUB_SETTINGS_PLACE } from "./github-failure-message";
import type { QueueWatchDelivery } from "./queue-watch-row";

// Every sentence the window says about main's background check of the review queue, in one place:
// how the reader will be told, why no check runs, when one last finished, what Notify me does
// and what it did, and the mark on a new row. Pure, so each sentence has a test, and so Settings
// and the start page cannot word one thing two ways.
//
// **No promise the build cannot keep.** This build is not signed by its developer, and macOS
// refuses its notifications without asking (measured: Electron's `failed` within 22 ms of
// `show()`). So on this build the sentences promise the two things that need no permission, one
// bounce of the Dock icon and the New mark on the start page, and say in plain words why there is
// no notification. The number on the Dock icon is set too, but whether macOS draws it for an
// unsigned app is not measured, so no sentence promises it. The words "signed by its developer"
// are the whole explanation: a reader needs to know it is the build and not their settings, and
// nothing they can change in System Settings will make a banner appear.

/** An interval the reader can choose, off aside. */
export type WatchEvery = Exclude<QueueWatchEvery, "off">;

/** What Notify me chooses: the middle of the three, often enough that a request waits minutes,
 * not an hour, and seldom enough that a day costs under a hundred asks of gh. */
export const NOTIFY_ME_EVERY: WatchEvery = "10m";

/** "every 10 minutes", in the middle of a sentence. */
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

/** How a pull request that starts needing the reader's review reaches them. */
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

/** Why no check runs. Each names `GITHUB_SETTINGS_PLACE`, which the row draws as the link. */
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

/** When a check last finished, against `now`; or that none has yet, which is also what a reader
 * sees while every check fails (a network that is down), so it promises nothing about when. */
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

/** The start page's one-press way to turn the check on, in the queue's heading. */
export const NOTIFY_ME = "Notify me";

export const NOTIFY_ME_HINT = `Checks GitHub ${everyPhrase(NOTIFY_ME_EVERY)} while Reviewer is running, and tells you when a pull request needs your review.`;

/** Under the queue's heading after Notify me, for the rest of the visit: what now happens, in the
 * way this build can do it. */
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

/** The mark on a row, and its tooltip. */
export const NEW_MARK = "New";
export const NEW_MARK_HINT = "Started needing your review since you last looked here.";
