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

// Review automatically: which of the pull requests main's background check just told the reader
// about it starts the reader's command on, by itself (`main/queue-watch/auto-review.ts` carries it
// out, as a Review press made by main). Pure and node-free, the clock passed in.
//
// The rules are the reader's limits on their own agent's spending:
//
//   - **Only what the check told.** A new request (`requested`, `requestedAgain`), and new commits
//     only when the reader opted in. The first check of a launch tells nothing, so a request that
//     arrived while Reviewer was closed waits for the reader.
//   - **Never a draft, an archived pull request, or one with no base to fetch.**
//   - **From whom.** Anyone, or the logins named (the author) and `org/team` slugs (a team whose
//     review is requested now).
//   - **How big.** Over the cap in changed lines, or of a size GitHub did not say, is skipped.
//   - **How many.** At most `perDay` starts a local day, counted in a record main persists, so a
//     relaunch does not reset it; and one at a time: while the last automatic review is out, or a
//     start is under way, every other candidate is skipped and stays in To review for the reader.
//     Nothing is queued for later: a stack of twenty starts one. Out is stricter than the row's
//     Agent working, which ends with the command's run: a command that starts an agent in the
//     background and exits at once would otherwise free the next start a moment later. So out
//     lasts until a review of that commit arrives, the run fails, or `AGENT_WORKING_MS` passes.

/** The limits the reader confirmed in main's dialog: every knob of Review automatically but on. */
export const AutoReviewLimits = z.object({
  from: AutoReviewFrom,
  maxLines: AutoReviewMaxLines,
  perDay: z.int().min(AUTO_REVIEW_PER_DAY.min).max(AUTO_REVIEW_PER_DAY.max),
  newCommits: z.boolean(),
});
export type AutoReviewLimits = z.infer<typeof AutoReviewLimits>;

/** What main keeps once the reader confirmed Review automatically in its own dialog: the command
 * line it was confirmed for and the limits. Main's key, never a `Settings` key, because the window
 * can write those. */
export const AutoReviewConsent = z.object({
  line: z.string().min(1).max(AGENT_COMMAND_MAX),
  limits: AutoReviewLimits,
});
export type AutoReviewConsent = z.infer<typeof AutoReviewConsent>;

export function limitsOf(settings: AutoReviewSettings): AutoReviewLimits {
  const { from, maxLines, perDay, newCommits } = settings;
  return { from, maxLines, perDay, newCommits };
}

/** A login or team as "Only these people" matches it: GitHub's GraphQL names a bot `dependabot`,
 * its pages `dependabot[bot]`. */
function senderKey(name: string): string {
  return name.toLowerCase().replace(/\[bot\]$/u, "");
}

/** Whether `current` lets Reviewer start a review `consented` would not: more senders, a larger
 * cap, more a day, or new commits. */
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

/** Whether main may review on its own now: the setting is on, and the reader confirmed the command
 * it would run, `line`, with limits no looser than these. */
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

/** A review main started: the pull request, the commit its worktree stood on, and when. */
export const AutoStart = z.object({
  pullRequest: PullRequest,
  title: z.string().max(TITLE_MAX),
  head: CommitSha,
  action: AutoReviewAction,
  at: z.iso.datetime(),
});
export type AutoStart = z.infer<typeof AutoStart>;

/** Why a pull request the check told about was not reviewed automatically. */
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
  // What stopped a start main tried: no checkout of the repository found, the fetch, or main's
  // refusal to run the command.
  z.object({ kind: z.literal("noCheckout"), pullRequest: PullRequest }),
  z.object({ kind: z.literal("fetchFailed"), pullRequest: PullRequest }),
  z.object({ kind: z.literal("commandRefused"), pullRequest: PullRequest }),
]);
export type AutoReviewSkip = z.infer<typeof AutoReviewSkip>;

/** The latest check's skips: the first, how many more, and when. */
export const AutoReviewSkipped = z.object({
  skip: AutoReviewSkip,
  more: z.int().nonnegative(),
  at: z.iso.datetime(),
});
export type AutoReviewSkipped = z.infer<typeof AutoReviewSkipped>;

/** What main keeps between launches: the day counted, how many started that day, the last start,
 * and the last skip. */
export const AutoReviewRecord = z.object({
  /** The local day `count` is of, `YYYY-MM-DD`. */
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

/** A stored record, or the empty one for a value that does not read. */
export function readAutoReviewRecord(stored: unknown): AutoReviewRecord {
  const read = AutoReviewRecord.safeParse(stored);
  return read.success ? read.data : EMPTY_AUTO_REVIEW;
}

/** The local day of `now`, as the record counts it. */
export function dayOf(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** How many reviews started automatically on `now`'s day. */
export function startedToday(record: AutoReviewRecord, now: Date): number {
  return record.day === dayOf(now) ? record.count : 0;
}

/** The pull request to review, with the prompt it takes and the base to fetch. */
export type AutoReviewCandidate = {
  item: GitHubQueueItem;
  action: QueuePressAction;
  base: BranchName;
};

/** A run of the reader's command as the one-at-a-time rule reads it: when it started, in ms, and
 * whether it failed (ended other than by exiting 0, or never started). */
export type AutoRun = { startedAt: number; failed: boolean };

export type AutoReviewInput = {
  record: AutoReviewRecord;
  /** What this check told the reader about (`watchStep`), in its order. */
  told: readonly ToldPullRequest[];
  queue: GitHubQueue;
  recents: readonly RecentReview[];
  settings: AutoReviewSettings;
  /** The latest run of the reader's command for a pull request, or null. */
  runOf: (pr: PullRequest) => AutoRun | null;
  /** A start main has under way that the record does not hold yet. */
  starting: boolean;
  now: Date;
};

export type AutoReviewStep = {
  start: AutoReviewCandidate | null;
  skipped: readonly AutoReviewSkip[];
  next: AutoReviewRecord;
};

/** The press the last automatic review was, as the start screen's stage reads a press. */
export function autoPress(start: AutoStart): QueuePress {
  return { head: start.head, at: Date.parse(start.at), action: start.action };
}

/** Whether the last automatic review is still out (the header's rule). */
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
  // A pull request out of the queue (archived, past the page) may still have its agent at work,
  // so it holds the slot too, matched by the commit alone.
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

/** Whether `item` comes from someone `settings.from` names. */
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

/** Why `item` is not one to review automatically whatever the count, or null when it is. */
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

/** One check's decision: at most one pull request to start, and why each other candidate is not. */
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

/** The record once main started `candidate`, its worktree at `head`, the press taken at `at`. */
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

/** The record once a start main tried was stopped by `skip`. */
export function autoReviewFailed(
  record: AutoReviewRecord,
  skip: AutoReviewSkip,
  at: Date,
): AutoReviewRecord {
  return { ...record, lastSkip: { skip, more: 0, at: at.toISOString() } };
}
