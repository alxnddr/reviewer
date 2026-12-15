import * as z from "zod";
import { AutoReviewSkipped, AutoStart } from "./auto-review";
import { QUEUE_ITEMS_MAX } from "./github-ipc";
import { PullRequest } from "./pull-request";
import type { Delivery } from "./queue-watch";
import { QueueWatchEvery } from "./settings";

// The wire contract for main's background check of the review queue (`main/queue-watch/`). Two
// rows and two events, all small, because the check's answer is not new data for the window: the
// queue it asked is in main's memo, which the window's own `github:review-queue` reads, so the
// window learns that something changed and asks the rows it already asks.
//
// - `queue-watch:status` answers how the check stands: the interval, why it is paused, how macOS
//   lets this build tell the reader, when it last succeeded, and the pull requests it told about
//   that the reader has not seen on the start screen.
// - `queue-watch:seen` is the window saying the reader is looking at the start screen: main clears
//   the Dock's count and the delivered notification and folds what the reader saw into the
//   baseline (`shared/queue-watch.ts`'s `seenByReader`), and answers the status after.
// - `queue-watch:changed` (an event, carrying nothing) is sent after a check that told the reader
//   something, changed what is unseen or paused the check, and when macOS answers a notification.
//   It is never sent for `seen`, which the window sends on `changed`: one that did would loop.
// - `queue-watch:show` (an event, carrying nothing) is a click on the notification: bring the
//   start screen forward.

/** `Delivery` on the wire. */
const QueueWatchDelivery = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("untried") }),
  z.object({ kind: z.literal("banner") }),
  z.object({ kind: z.literal("dock") }),
]) satisfies z.ZodType<Delivery>;

/** Why an interval the reader chose is not being kept: gh not ready to ask as the reader, or a run
 * exposed to another program (`github/exposure.ts`), which never asks. */
export const QueueWatchPaused = z.enum(["noGh", "exposed"]);
export type QueueWatchPaused = z.infer<typeof QueueWatchPaused>;

export const QueueWatchStatus = z.object({
  every: QueueWatchEvery,
  /** Null while it runs as chosen, or while it is off. */
  paused: QueueWatchPaused.nullable(),
  delivery: QueueWatchDelivery,
  /** Whether this build is signed by its developer (`shared/developer-signed.ts`): the one thing
   * that decides whether macOS may show a banner at all. */
  developerSigned: z.boolean(),
  /** When the last successful check had its answer, or null for none yet. */
  lastCheck: z.iso.datetime().nullable(),
  /** Told about and not seen on the start screen since, in the order told. At most a page of the
   * queue: only pull requests still in "Needs your review" stay unseen. */
  unseen: z.array(PullRequest).max(QUEUE_ITEMS_MAX),
});
export type QueueWatchStatus = z.infer<typeof QueueWatchStatus>;

/** What Review automatically has done (`auto-review:status`): how many it started today, the
 * last start, which the start screen draws as that row's Agent working, and the last skip. */
export const AutoReviewStatus = z.object({
  today: z.int().nonnegative(),
  last: AutoStart.nullable(),
  lastSkip: AutoReviewSkipped.nullable(),
});
export type AutoReviewStatus = z.infer<typeof AutoReviewStatus>;
