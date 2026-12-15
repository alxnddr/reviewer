import * as z from "zod";
import { AutoReviewConsent, AutoReviewLimits, AutoReviewSkipped, AutoStart } from "./auto-review";
import { QUEUE_ITEMS_MAX } from "./github-ipc";
import { PullRequest } from "./pull-request";
import type { Delivery } from "./queue-watch";
import { QueueWatchEvery } from "./settings";

const QueueWatchDelivery = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("untried") }),
  z.object({ kind: z.literal("banner") }),
  z.object({ kind: z.literal("dock") }),
]) satisfies z.ZodType<Delivery>;

export const QueueWatchPaused = z.enum(["noGh", "exposed"]);
export type QueueWatchPaused = z.infer<typeof QueueWatchPaused>;

export const QueueWatchStatus = z.object({
  every: QueueWatchEvery,
  paused: QueueWatchPaused.nullable(),
  delivery: QueueWatchDelivery,
  developerSigned: z.boolean(),
  lastCheck: z.iso.datetime().nullable(),
  unseen: z.array(PullRequest).max(QUEUE_ITEMS_MAX),
});
export type QueueWatchStatus = z.infer<typeof QueueWatchStatus>;

export const AutoReviewStatus = z.object({
  today: z.int().nonnegative(),
  last: AutoStart.nullable(),
  lastSkip: AutoReviewSkipped.nullable(),
  consent: AutoReviewConsent.nullable(),
});
export type AutoReviewStatus = z.infer<typeof AutoReviewStatus>;

export const AutoReviewConfirmRequest = z.object({ limits: AutoReviewLimits });
export type AutoReviewConfirmRequest = z.infer<typeof AutoReviewConfirmRequest>;

export const AutoReviewConfirmRefusal = z.enum(["cancelled", "exposed", "noCommand"]);
export type AutoReviewConfirmRefusal = z.infer<typeof AutoReviewConfirmRefusal>;

export const AutoReviewConfirmResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), consent: AutoReviewConsent }),
  z.object({ ok: z.literal(false), code: AutoReviewConfirmRefusal }),
]);
export type AutoReviewConfirmResponse = z.infer<typeof AutoReviewConfirmResponse>;
