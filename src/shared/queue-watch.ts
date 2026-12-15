import type { CommitSha } from "./git";
import type { GitHubQueue } from "./github-ipc";
import { pullRequestKey, type PullRequest, type PullRequestKey } from "./pull-request";
import type { RecentReview } from "./review-ipc";
import { queueReviews, standingOf, type QueueStanding } from "./review-queue";
import { withoutUnshowable } from "./unshowable";

export type NeedsReviewReason =
  | { kind: "requested" }
  | { kind: "requestedAgain"; head: CommitSha }
  | { kind: "newCommits"; head: CommitSha };

export type ToldPullRequest = {
  pullRequest: PullRequest;
  title: string;
  reason: NeedsReviewReason;
};

export type SeenQueue = {
  login: string;
  at: number;
  needsReview: ReadonlyMap<PullRequestKey, NeedsReviewReason>;
  remembered: ReadonlyMap<PullRequestKey, NeedsReviewReason>;
  unseen: ReadonlyMap<PullRequestKey, ToldPullRequest>;
};

export type WatchStep = { next: SeenQueue; told: readonly ToldPullRequest[] };

export type QueueAnswer = { queue: GitHubQueue; at: number };

export const REMEMBERED_MAX = 500;

function reasonOf(standing: QueueStanding, head: CommitSha): NeedsReviewReason | null {
  switch (standing.kind) {
    case "review":
      return standing.again ? { kind: "requestedAgain", head } : { kind: "requested" };
    case "reReview":
      return { kind: "newCommits", head };
    case "inProgress":
    case "waiting":
      return null;
  }
}

function keepsRemembered(standing: QueueStanding | null): boolean {
  if (standing === null) {
    return false;
  }
  switch (standing.kind) {
    case "inProgress":
      return true;
    case "review":
    case "reReview":
    case "waiting":
      return false;
  }
}

function sameReason(a: NeedsReviewReason, b: NeedsReviewReason): boolean {
  switch (a.kind) {
    case "requested":
      return b.kind === "requested";
    case "requestedAgain":
      return b.kind === "requestedAgain" && b.head === a.head;
    case "newCommits":
      return b.kind === "newCommits" && b.head === a.head;
  }
}

type Observed =
  | { kind: "band"; key: PullRequestKey; told: ToldPullRequest }
  | { kind: "out"; key: PullRequestKey; keepsRemembered: boolean };

function observe(queue: GitHubQueue, recents: readonly RecentReview[]): Observed[] {
  return queue.items.map((item) => {
    const key = pullRequestKey(item.pullRequest);
    const standing = standingOf(item, queueReviews(item, recents));
    const reason = standing === null ? null : reasonOf(standing, item.head);
    return reason === null
      ? { kind: "out", key, keepsRemembered: keepsRemembered(standing) }
      : { kind: "band", key, told: { pullRequest: item.pullRequest, title: item.title, reason } };
  });
}

function rememberedAfter(
  remembered: ReadonlyMap<PullRequestKey, NeedsReviewReason>,
  observed: readonly Observed[],
): Map<PullRequestKey, NeedsReviewReason> {
  const next = new Map(remembered);
  for (const seen of observed) {
    // Delete first: a Map re-set keeps its old position, and "newest" is insertion order.
    next.delete(seen.key);
    if (seen.kind === "band") {
      next.set(seen.key, seen.told.reason);
    } else if (seen.keepsRemembered) {
      const kept = remembered.get(seen.key);
      if (kept !== undefined) {
        next.set(seen.key, kept);
      }
    }
  }
  const excess = [...next.keys()].slice(0, Math.max(0, next.size - REMEMBERED_MAX));
  for (const key of excess) {
    next.delete(key);
  }
  return next;
}

function advance(
  previous: SeenQueue,
  queue: GitHubQueue,
  recents: readonly RecentReview[],
  at: number,
): WatchStep {
  const observed = observe(queue, recents);
  const band = observed.flatMap((seen) => (seen.kind === "band" ? [seen] : []));
  const told = band
    .filter(({ key, told: { reason } }) => {
      const remembered = previous.remembered.get(key);
      return (
        !previous.needsReview.has(key) &&
        (remembered === undefined || !sameReason(remembered, reason))
      );
    })
    .map((seen) => seen.told);
  const inBand = new Map(band.map((seen) => [seen.key, seen.told]));
  const unseen = new Map<PullRequestKey, ToldPullRequest>();
  for (const key of previous.unseen.keys()) {
    const now = inBand.get(key);
    if (now !== undefined) {
      unseen.set(key, now);
    }
  }
  for (const pullRequest of told) {
    unseen.set(pullRequestKey(pullRequest.pullRequest), pullRequest);
  }
  return {
    next: {
      login: previous.login,
      at,
      needsReview: new Map(band.map((seen) => [seen.key, seen.told.reason])),
      remembered: rememberedAfter(previous.remembered, observed),
      unseen,
    },
    told,
  };
}

export function watchStep(
  previous: SeenQueue | null,
  login: string,
  queue: GitHubQueue,
  recents: readonly RecentReview[],
  now: number,
): WatchStep {
  if (previous === null || previous.login !== login) {
    const empty: SeenQueue = {
      login,
      at: now,
      needsReview: new Map(),
      remembered: new Map(),
      unseen: new Map(),
    };
    return { next: { ...advance(empty, queue, recents, now).next, unseen: new Map() }, told: [] };
  }
  return advance(previous, queue, recents, now);
}

export function seenByReader(
  previous: SeenQueue,
  answer: QueueAnswer | null,
  recents: readonly RecentReview[],
): SeenQueue {
  const next =
    answer === null || answer.at <= previous.at
      ? previous
      : advance(previous, answer.queue, recents, answer.at).next;
  return { ...next, unseen: new Map() };
}

export type Delivery = { kind: "untried" } | { kind: "banner" } | { kind: "dock" };

export type NotificationText = { title: string; body: string };

export type TellPlan = {
  notify: NotificationText | null;
  badge: string;
};

export type ToldList = readonly [ToldPullRequest, ...ToldPullRequest[]];

const TITLE_SHOWN_MAX = 80;

// macOS truncates a notification body past this many UTF-8 bytes (Electron docs).
const BODY_BYTES_UNDER = 256;

const ELLIPSIS = "…";

const NAMED_OF_MANY = 2;

export function tellPlan(
  told: readonly ToldPullRequest[],
  unseen: number,
  windowFocused: boolean,
): TellPlan {
  const [first, ...rest] = told;
  return {
    notify: first === undefined || windowFocused ? null : notificationText([first, ...rest]),
    badge: unseen === 0 ? "" : String(unseen),
  };
}

export function notificationText(told: ToldList): NotificationText {
  const [first] = told;
  if (told.length === 1) {
    return { title: singleTitle(first.reason), body: fitBody([first]) };
  }
  const title = `${told.length} pull requests need your review`;
  if (told.length === 2) {
    return { title, body: fitBody(told) };
  }
  const named = told.slice(0, NAMED_OF_MANY).map((each) => headingName(each.pullRequest));
  const more = told.length - NAMED_OF_MANY;
  return { title, body: cutToBytes(`${named.join(", ")} and ${more} more`, BODY_BYTES_UNDER - 1) };
}

export function autoReviewText(pr: PullRequest, title: string): NotificationText {
  return {
    title: `Reviewing ${headingName(pr)} automatically`,
    body: cutToBytes(shownTitle(title), BODY_BYTES_UNDER - 1),
  };
}

function singleTitle(reason: NeedsReviewReason): string {
  switch (reason.kind) {
    case "requested":
      return "Review requested";
    case "requestedAgain":
      return "Review requested again";
    case "newCommits":
      return "New commits to review";
  }
}

function headingName(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return `${pr.owner}/${pr.repo} #${pr.number}`;
  }
}

function fitBody(told: readonly ToldPullRequest[]): string {
  const lines = told.map((each) => ({
    name: headingName(each.pullRequest),
    title: shownTitle(each.title),
  }));
  const body = (): string =>
    lines.map((line) => (line.title === "" ? line.name : `${line.name}: ${line.title}`)).join("\n");
  const limit = BODY_BYTES_UNDER - 1;
  for (const line of lines.toReversed()) {
    const over = utf8Length(body()) - limit;
    if (over <= 0) {
      break;
    }
    line.title = cutToBytes(line.title, utf8Length(line.title) - over);
    if (line.title === ELLIPSIS) {
      line.title = "";
    }
  }
  return cutToBytes(body(), limit);
}

function shownTitle(title: string): string {
  const shown = withoutUnshowable(title).replaceAll("\n", " ");
  const points = [...shown];
  return points.length <= TITLE_SHOWN_MAX
    ? shown
    : `${points.slice(0, TITLE_SHOWN_MAX - 1).join("")}${ELLIPSIS}`;
}

function cutToBytes(text: string, max: number): string {
  if (utf8Length(text) <= max) {
    return text;
  }
  let kept = "";
  let bytes = utf8Length(ELLIPSIS);
  if (bytes > max) {
    return "";
  }
  for (const point of text) {
    bytes += utf8Length(point);
    if (bytes > max) {
      break;
    }
    kept += point;
  }
  return `${kept}${ELLIPSIS}`;
}

const UTF8_ONE_BYTE_BELOW = 0x80;
const UTF8_TWO_BYTES_BELOW = 0x800;
const UTF8_THREE_BYTES_BELOW = 0x10000;

function utf8Length(text: string): number {
  let bytes = 0;
  for (const point of text) {
    const code = point.codePointAt(0) ?? 0;
    if (code < UTF8_ONE_BYTE_BELOW) {
      bytes += 1;
    } else if (code < UTF8_TWO_BYTES_BELOW) {
      bytes += 2;
    } else if (code < UTF8_THREE_BYTES_BELOW) {
      bytes += 3;
    } else {
      bytes += 4;
    }
  }
  return bytes;
}
