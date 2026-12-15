import * as z from "zod";
import { AGENT_COMMAND_MAX } from "./agent-command";
import { BranchName, CommitSha } from "./git";
import { TITLE_MAX, type GitHubQueue, type GitHubQueueItem } from "./github-ipc";
import { PullRequest, pullRequestKey } from "./pull-request";
import type { ToldPullRequest } from "./queue-watch";
import type { RecentReview } from "./review-ipc";
import {
  AGENT_WORKING_MS,
  queueReviews,
  standingOf,
  type QueuePress,
  type QueuePressAction,
  type QueueStanding,
} from "./review-queue";
import {
  AUTO_REVIEW_PER_DAY,
  AutoReviewFrom,
  AutoReviewMaxLines,
  type AutoReviewSettings,
} from "./settings";

export const AutoReviewLimits = z.object({
  from: AutoReviewFrom,
  maxLines: AutoReviewMaxLines,
  perDay: z.int().min(AUTO_REVIEW_PER_DAY.min).max(AUTO_REVIEW_PER_DAY.max),
  newCommits: z.boolean(),
});
export type AutoReviewLimits = z.infer<typeof AutoReviewLimits>;

export const AutoReviewConsent = z.object({
  line: z.string().min(1).max(AGENT_COMMAND_MAX),
  limits: AutoReviewLimits,
});
export type AutoReviewConsent = z.infer<typeof AutoReviewConsent>;

export function limitsOf(settings: AutoReviewSettings): AutoReviewLimits {
  const { from, maxLines, perDay, newCommits } = settings;
  return { from, maxLines, perDay, newCommits };
}

function senderKey(name: string): string {
  return name.toLowerCase().replace(/\[bot\]$/u, "");
}

export function looser(current: AutoReviewLimits, consented: AutoReviewLimits): boolean {
  return (
    looserFrom(current.from, consented.from) ||
    looserLines(current.maxLines, consented.maxLines) ||
    current.perDay > consented.perDay ||
    (current.newCommits && !consented.newCommits)
  );
}

function looserFrom(current: AutoReviewFrom, consented: AutoReviewFrom): boolean {
  switch (current.kind) {
    case "anyone":
      return consented.kind !== "anyone";
    case "only": {
      if (consented.kind === "anyone") {
        return false;
      }
      const named = new Set(consented.senders.map(senderKey));
      return current.senders.some((sender) => !named.has(senderKey(sender)));
    }
  }
}

function looserLines(current: AutoReviewMaxLines, consented: AutoReviewMaxLines): boolean {
  if (consented === "off") {
    return false;
  }
  return current === "off" || current > consented;
}

export function autoReviewAllowed(
  settings: AutoReviewSettings,
  consent: AutoReviewConsent | null,
  line: string | null,
): boolean {
  return (
    settings.on &&
    consent !== null &&
    consent.line === line &&
    !looser(limitsOf(settings), consent.limits)
  );
}

export const AutoReviewAction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("review") }),
  z.object({ kind: z.literal("reReview"), since: CommitSha }),
]) satisfies z.ZodType<QueuePressAction>;

export const AutoStart = z.object({
  pullRequest: PullRequest,
  title: z.string().max(TITLE_MAX),
  head: CommitSha,
  action: AutoReviewAction,
  at: z.iso.datetime(),
});
export type AutoStart = z.infer<typeof AutoStart>;

export const AutoReviewSkip = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("draft"), pullRequest: PullRequest }),
  z.object({
    kind: z.literal("notFrom"),
    pullRequest: PullRequest,
    author: z.string().max(256).nullable(),
  }),
  z.object({
    kind: z.literal("tooLarge"),
    pullRequest: PullRequest,
    lines: z.int().nonnegative(),
    max: z.int().positive(),
  }),
  z.object({ kind: z.literal("sizeUnknown"), pullRequest: PullRequest }),
  z.object({ kind: z.literal("noBase"), pullRequest: PullRequest }),
  z.object({ kind: z.literal("dailyCap"), pullRequest: PullRequest, perDay: z.int().positive() }),
  z.object({ kind: z.literal("oneAtATime"), pullRequest: PullRequest }),
  z.object({ kind: z.literal("noCheckout"), pullRequest: PullRequest }),
  z.object({ kind: z.literal("fetchFailed"), pullRequest: PullRequest }),
  z.object({ kind: z.literal("commandRefused"), pullRequest: PullRequest }),
]);
export type AutoReviewSkip = z.infer<typeof AutoReviewSkip>;

export const AutoReviewSkipped = z.object({
  skip: AutoReviewSkip,
  more: z.int().nonnegative(),
  at: z.iso.datetime(),
});
export type AutoReviewSkipped = z.infer<typeof AutoReviewSkipped>;

export const AutoReviewRecord = z.object({
  day: z.string().max(10),
  count: z.int().nonnegative(),
  last: AutoStart.nullable(),
  lastSkip: AutoReviewSkipped.nullable(),
});
export type AutoReviewRecord = z.infer<typeof AutoReviewRecord>;

export const EMPTY_AUTO_REVIEW: AutoReviewRecord = {
  day: "",
  count: 0,
  last: null,
  lastSkip: null,
};

export function readAutoReviewRecord(stored: unknown): AutoReviewRecord {
  const read = AutoReviewRecord.safeParse(stored);
  return read.success ? read.data : EMPTY_AUTO_REVIEW;
}

export function dayOf(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export function startedToday(record: AutoReviewRecord, now: Date): number {
  return record.day === dayOf(now) ? record.count : 0;
}

export type AutoReviewCandidate = {
  item: GitHubQueueItem;
  action: QueuePressAction;
  base: BranchName;
};

export type AutoRun = { startedAt: number; failed: boolean };

export type AutoReviewInput = {
  record: AutoReviewRecord;
  told: readonly ToldPullRequest[];
  queue: GitHubQueue;
  recents: readonly RecentReview[];
  settings: AutoReviewSettings;
  runOf: (pr: PullRequest) => AutoRun | null;
  starting: boolean;
  now: Date;
};

export type AutoReviewStep = {
  start: AutoReviewCandidate | null;
  skipped: readonly AutoReviewSkip[];
  next: AutoReviewRecord;
};

export function autoPress(start: AutoStart): QueuePress {
  return { head: start.head, at: Date.parse(start.at), action: start.action };
}

function stillOut(input: AutoReviewInput): boolean {
  const last = input.record.last;
  if (last === null) {
    return false;
  }
  const at = Date.parse(last.at);
  if (input.now.getTime() - at >= AGENT_WORKING_MS) {
    return false;
  }
  const key = pullRequestKey(last.pullRequest);
  const item = input.queue.items.find((each) => pullRequestKey(each.pullRequest) === key);
  const reviews =
    item === undefined
      ? input.recents.map((review) => ({ review }))
      : queueReviews(item, input.recents);
  const arrived = reviews.some(
    ({ review }) => review.summary?.reviewedHead === last.head && Date.parse(review.modified) >= at,
  );
  const run = input.runOf(last.pullRequest);
  const failed = run !== null && run.startedAt >= at && run.failed;
  return !arrived && !failed;
}

function fromNamed(item: GitHubQueueItem, from: AutoReviewSettings["from"]): boolean {
  switch (from.kind) {
    case "anyone":
      return true;
    case "only": {
      const named = new Set(from.senders.map(senderKey));
      const author = item.author === null ? null : senderKey(item.author);
      return (
        (author !== null && named.has(author)) ||
        (item.teams ?? []).some((team) => named.has(team.toLowerCase()))
      );
    }
  }
}

export function limitSkip(
  item: GitHubQueueItem,
  settings: AutoReviewSettings,
): AutoReviewSkip | null {
  const pullRequest = item.pullRequest;
  if (item.draft) {
    return { kind: "draft", pullRequest };
  }
  if (!fromNamed(item, settings.from)) {
    return { kind: "notFrom", pullRequest, author: item.author };
  }
  if (settings.maxLines !== "off") {
    if (item.changedLines === undefined) {
      return { kind: "sizeUnknown", pullRequest };
    }
    if (item.changedLines > settings.maxLines) {
      return { kind: "tooLarge", pullRequest, lines: item.changedLines, max: settings.maxLines };
    }
  }
  return null;
}

export function autoReviewStep(input: AutoReviewInput): AutoReviewStep {
  const { record, settings, now } = input;
  const today = dayOf(now);
  const count = startedToday(record, now);
  let busy = input.starting || stillOut(input);
  let start: AutoReviewCandidate | null = null;
  const skipped: AutoReviewSkip[] = [];
  for (const told of input.told) {
    if (told.reason.kind === "newCommits" && !settings.newCommits) {
      continue;
    }
    const key = pullRequestKey(told.pullRequest);
    const item = input.queue.items.find((each) => pullRequestKey(each.pullRequest) === key);
    if (item === undefined || item.archivedAt !== undefined) {
      continue;
    }
    const standing = standingOf(item, queueReviews(item, input.recents));
    const action = standing === null ? null : actionOf(standing);
    if (action === null) {
      continue;
    }
    const skip = limitSkip(item, settings);
    if (skip !== null) {
      skipped.push(skip);
    } else if (item.base === null) {
      skipped.push({ kind: "noBase", pullRequest: item.pullRequest });
    } else if (count >= settings.perDay) {
      skipped.push({ kind: "dailyCap", pullRequest: item.pullRequest, perDay: settings.perDay });
    } else if (busy) {
      skipped.push({ kind: "oneAtATime", pullRequest: item.pullRequest });
    } else {
      start = { item, action, base: item.base };
      busy = true;
    }
  }
  const [first, ...rest] = skipped;
  return {
    start,
    skipped,
    next: {
      day: today,
      count,
      last: record.last,
      lastSkip:
        first === undefined
          ? record.lastSkip
          : { skip: first, more: rest.length, at: now.toISOString() },
    },
  };
}

function actionOf(standing: QueueStanding): QueuePressAction | null {
  switch (standing.kind) {
    case "review":
      return { kind: "review" };
    case "reReview":
      return { kind: "reReview", since: standing.since };
    case "inProgress":
    case "waiting":
      return null;
  }
}

export function autoReviewStarted(
  record: AutoReviewRecord,
  candidate: AutoReviewCandidate,
  head: CommitSha,
  at: Date,
): AutoReviewRecord {
  return {
    ...record,
    day: dayOf(at),
    count: startedToday(record, at) + 1,
    last: {
      pullRequest: candidate.item.pullRequest,
      title: candidate.item.title,
      head,
      action: candidate.action,
      at: at.toISOString(),
    },
  };
}

export function autoReviewFailed(
  record: AutoReviewRecord,
  skip: AutoReviewSkip,
  at: Date,
): AutoReviewRecord {
  return { ...record, lastSkip: { skip, more: 0, at: at.toISOString() } };
}
