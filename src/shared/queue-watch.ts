import type { CommitSha } from "./git";
import type { GitHubQueue } from "./github-ipc";
import { pullRequestKey, type PullRequest, type PullRequestKey } from "./pull-request";
import type { RecentReview } from "./review-ipc";
import { queueReviews, standingOf, type QueueStanding } from "./review-queue";
import { withoutUnshowable } from "./unshowable";

// What main's background check (`main/queue-watch/`) tells the reader, decided: which pull
// requests newly need their review, and the words of the notification that says so. Pure and
// node-free, time passed in, so every rule below is a test (`queue-watch.test.ts`) and the
// effectful half only asks, keeps the state and carries out a plan.
//
// **"New" means newly in "Needs your review", compared with the last successful check for the
// same login.** The band is the start screen's own (`shared/review-queue.ts`'s standing), so the
// notification and the row it points at never disagree about whether a pull request needs the
// reader. Each clause of the rule closes a way to be wrong:
//
//   - **In the band now and not at the last check.** A pull request that sits in the band through
//     several pushes was news once; each push after that is not.
//   - **And not remembered there for the same reason.** The queue is one page of fifty, ordered by
//     GitHub's `updatedAt`, which any activity moves, so a pull request can drop off the page and
//     come back unchanged; and a review here at the head takes one out of the band until that
//     review is deleted. Neither is news. `remembered` keeps the last reason seen for every pull
//     request that was in the band this launch, pruned to the newest `REMEMBERED_MAX`, and a
//     return for the same reason (`sameReason`) is quiet. A new reason is a new event: new commits
//     after the reader's review, or a request at a commit they already reviewed.
//   - **Forgotten when GitHub says the reader is not needed.** A pull request seen in the answer as
//     waiting on the author (the reader submitted at the head, or nothing is asked) or as not the
//     reader's at all (a request withdrawn) loses its remembered reason. Without this, an author
//     who asks again at the same commit after the reader answered the first request would be
//     quiet, since `requestedAgain` at that head is what was remembered. A review here at the head
//     (in progress) keeps it: that is this machine's state, which a deleted file undoes.
//   - **Only a successful check moves the baseline.** A failed one (gh, the network, the recents
//     listing) makes no step, so the next success compares with the last one and tells what
//     arrived meanwhile. A sign-out and a sign-in as the same login is the same thing.
//   - **The first check for a login is the baseline**, at launch or after the previous state was
//     another login's: it records and tells nothing, because everything is "new" to a watcher that
//     has seen nothing, and a launch is not an event. Another login's state is dropped whole.
//
// A draft is told like any other pull request in the band, and its going ready tells nothing: the
// band does not look at drafts, and the window's mark must sit on rows the band draws.
//
// **Seen by the reader advances the baseline without a request** (`seenByReader`). When the
// window says the start screen was seen, `unseen` empties, and an answer main's memo holds for the
// login that is newer than the last check is folded in by the same rule, telling nothing: a pull
// request the reader saw arrive on screen at 10:00 is not news at the 10:05 check. Asking GitHub
// for this would spend a `gh` run on something the window already drew.
//
// **The words** (`notificationText`) name pull requests as headings do (`acme/api #91`), with the
// author's title. A title is someone else's text, so it is scrubbed by `shared/unshowable.ts`'s
// rule (its line feeds become spaces, since the body puts one pull request per line) and cut to
// `TITLE_SHOWN_MAX` characters. The body stays under `BODY_BYTES_UNDER` bytes of UTF-8, the size
// Electron documents macOS truncating a notification at, and it is the last title that is cut
// first: the first pull request named is the one the title of the notification is mostly about.
// Cuts are by code point, never inside a character.

/** Why a pull request is in "Needs your review", and the part of it that makes it news. */
export type NeedsReviewReason =
  /** A first request: nothing of the reader's says a commit. */
  | { kind: "requested" }
  /** Asked again at `head`, a commit the reader already submitted a review of. */
  | { kind: "requestedAgain"; head: CommitSha }
  /** `head` is past the commit the reader's last review read. */
  | { kind: "newCommits"; head: CommitSha };

/** A pull request the reader was told about, as the notification and the window name it. */
export type ToldPullRequest = {
  pullRequest: PullRequest;
  title: string;
  reason: NeedsReviewReason;
};

/** What the last successful check saw, for one login. */
export type SeenQueue = {
  /** The login the queue was asked as. Main's `QueueLogin`, typed here as the string it is,
   * because that brand is declared in main, which shared cannot import. */
  login: string;
  /** When that check's answer was had, in milliseconds. */
  at: number;
  /** Every pull request in "Needs your review" at that check, by key. */
  needsReview: ReadonlyMap<PullRequestKey, NeedsReviewReason>;
  /** The reason last seen for every pull request in the band this launch, whether or not it is
   * still on the first page, oldest first. Pruned to the newest `REMEMBERED_MAX`. */
  remembered: ReadonlyMap<PullRequestKey, NeedsReviewReason>;
  /** Told about and not yet seen by the reader on the start screen, in the order told. */
  unseen: ReadonlyMap<PullRequestKey, ToldPullRequest>;
};

/** One successful check's outcome: the state to keep, and what to tell. */
export type WatchStep = { next: SeenQueue; told: readonly ToldPullRequest[] };

/** An answer to the queue and when it was had: what main's memo holds. */
export type QueueAnswer = { queue: GitHubQueue; at: number };

/** How many pull requests' reasons are remembered. A launch that sees more than this many pull
 * requests in the band is far past any reader's queue; the bound only keeps a launch that runs
 * for months from growing without end. */
export const REMEMBERED_MAX = 500;

/** The reason `standing` puts its pull request in "Needs your review" at `head`, or null for a
 * standing in another band. */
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

/** Whether a remembered reason survives seeing its pull request with `standing` out of the band:
 * only while a review here reads the head (the header's "forgotten" clause). */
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

/** One pull request of an answer, as the rule reads it. */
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

/** `remembered` with the band's reasons set as the newest and the forgotten keys gone, pruned to
 * the newest `REMEMBERED_MAX`. */
function rememberedAfter(
  remembered: ReadonlyMap<PullRequestKey, NeedsReviewReason>,
  observed: readonly Observed[],
): Map<PullRequestKey, NeedsReviewReason> {
  const next = new Map(remembered);
  for (const seen of observed) {
    // Deleting first moves a key set again to the end, which is what "newest" is here.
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

/** `previous` advanced by one answer of the same login, and what that answer makes news. */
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
  // Still unseen: what was told before and is still in the band, as it stands now, then what is
  // told by this answer.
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

/** One successful check of `login`'s queue at `now`. The first for a login (or after `previous`
 * was another login's) is the baseline: it records and tells nothing. */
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

/** The reader saw the start screen: nothing is unseen now, and `answer` (main's memo for the
 * login, null when it holds none), when newer than the last check, becomes the baseline without a
 * word, so what the reader saw on screen is not told at the next check. */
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

// --- telling ------------------------------------------------------------------------------------

/** How a told check reaches the reader, learned from what macOS answered this launch. */
export type Delivery =
  | { kind: "untried" }
  /** macOS showed a notification (Electron's `show`). */
  | { kind: "banner" }
  /** macOS refused one (Electron's `failed`): the Dock's count and one bounce instead. */
  | { kind: "dock" };

/** A notification's two lines. */
export type NotificationText = { title: string; body: string };

/** What one check does to tell the reader. */
export type TellPlan = {
  /** Null when nothing is said loudly: nothing new, or a Reviewer window is focused. */
  notify: NotificationText | null;
  /** The number on the Dock icon: the unseen count, "" when none. */
  badge: string;
};

/** Told pull requests, at least one: a notification about nothing is not representable. */
export type ToldList = readonly [ToldPullRequest, ...ToldPullRequest[]];

/** The most characters of someone else's title a notification shows. */
const TITLE_SHOWN_MAX = 80;

/** A notification body stays under this many bytes of UTF-8: Electron documents macOS truncating a
 * notification at 256 bytes. */
const BODY_BYTES_UNDER = 256;

const ELLIPSIS = "…";

/** How many pull requests the body of a notification about three or more names. */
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

/** The notification for a review main started by itself (Review automatically). */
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

/** `acme/api #91`: the spelling `renderer/src/lib/pull-request-names.ts`'s `pullRequestName`
 * gives a heading, written again here because shared cannot import the renderer. */
function headingName(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return `${pr.owner}/${pr.repo} #${pr.number}`;
  }
}

/** One line per pull request, `name: title`, the last title cut first until the body fits; a
 * title cut to nothing goes with its colon, and names that still do not fit are cut as text. */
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

/** Someone else's title as a notification shows it: unshowable characters out, line feeds as
 * spaces, at most `TITLE_SHOWN_MAX` characters. */
function shownTitle(title: string): string {
  const shown = withoutUnshowable(title).replaceAll("\n", " ");
  const points = [...shown];
  return points.length <= TITLE_SHOWN_MAX
    ? shown
    : `${points.slice(0, TITLE_SHOWN_MAX - 1).join("")}${ELLIPSIS}`;
}

/** `text` as it is when it fits in `max` bytes of UTF-8, else the most whole characters that fit
 * with the ellipsis after them; "" when not even the ellipsis fits. */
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

/** The code points below which UTF-8 spends one, two and three bytes; four above. */
const UTF8_ONE_BYTE_BELOW = 0x80;
const UTF8_TWO_BYTES_BELOW = 0x800;
const UTF8_THREE_BYTES_BELOW = 0x10000;

/** `text`'s length in UTF-8, counted by code point, so the module needs no `TextEncoder` global
 * (shared compiles with no DOM or node types it could rely on in both processes). */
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
