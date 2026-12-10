import { describe, expect, it } from "vitest";
import type { GitHubQueueItem } from "./github-ipc";
import { githubPullRequestOf, pullRequestKey, type PullRequestKey } from "./pull-request";
import { A, B, HEAD, OTHER, PR, item, review } from "./queue-fixtures";
import {
  REMEMBERED_MAX,
  notificationText,
  seenByReader,
  tellPlan,
  watchStep,
  type NeedsReviewReason,
  type SeenQueue,
  type ToldPullRequest,
} from "./queue-watch";

// What counts as news for main's background check (`shared/queue-watch.ts`), one test per row of
// the design's table, then the cases the table leaves out, then the words.

const LOGIN = "sam";
const T1 = 1_000;
const T2 = 2_000;
const T3 = 3_000;
const T4 = 4_000;
const TITLE = "Use websockets for the queue";
const API = githubPullRequestOf({ owner: "acme", repo: "api" }, 91);

function queueOf(...items: GitHubQueueItem[]): { items: GitHubQueueItem[]; total: number } {
  return { items, total: items.length };
}

const ASKED = item({ requested: true });
const REQUESTED: NeedsReviewReason = { kind: "requested" };

function told(
  reason: NeedsReviewReason,
  overrides: Partial<ToldPullRequest> = {},
): ToldPullRequest {
  return { pullRequest: PR, title: TITLE, reason, ...overrides };
}

/** The state after a first check of `queue`: the baseline every later case steps from. */
function baseline(...items: GitHubQueueItem[]): SeenQueue {
  return watchStep(null, LOGIN, queueOf(...items), [], T1).next;
}

describe("watchStep, the design's table", () => {
  it("tells nothing on the first check after launch, and records the band as the baseline", () => {
    const step = watchStep(null, LOGIN, queueOf(ASKED), [], T1);
    expect(step.told).toEqual([]);
    expect(step.next).toEqual({
      login: LOGIN,
      at: T1,
      needsReview: new Map([[pullRequestKey(PR), REQUESTED]]),
      remembered: new Map([[pullRequestKey(PR), REQUESTED]]),
      unseen: new Map(),
    });
  });

  it("tells a first request that arrives after the baseline", () => {
    const step = watchStep(baseline(), LOGIN, queueOf(ASKED), [], T2);
    expect(step.told).toEqual([told(REQUESTED)]);
    expect(step.next.unseen).toEqual(new Map([[pullRequestKey(PR), told(REQUESTED)]]));
  });

  it("tells a request again at the commit already reviewed, which was waiting out of the band", () => {
    const mine = { state: "commented", at: "2026-12-07T10:00:00Z", commit: HEAD } as const;
    const step = watchStep(
      baseline(item({ mine })),
      LOGIN,
      queueOf(item({ mine, requested: true })),
      [],
      T2,
    );
    expect(step.told).toEqual([told({ kind: "requestedAgain", head: HEAD })]);
  });

  it("tells new commits after the reader's review", () => {
    const mine = { state: "approved", at: "2026-12-07T10:00:00Z", commit: A } as const;
    const step = watchStep(
      baseline(item({ mine, head: A })),
      LOGIN,
      queueOf(item({ mine, head: HEAD })),
      [],
      T2,
    );
    expect(step.told).toEqual([told({ kind: "newCommits", head: HEAD })]);
  });

  it("tells nothing for more commits while the pull request already sits in the band", () => {
    const mine = { state: "approved", at: "2026-12-07T10:00:00Z", commit: A } as const;
    const step = watchStep(
      baseline(item({ mine, head: B })),
      LOGIN,
      queueOf(item({ mine, head: HEAD })),
      [],
      T2,
    );
    expect(step.told).toEqual([]);
    expect(step.next.needsReview).toEqual(
      new Map([[pullRequestKey(PR), { kind: "newCommits", head: HEAD }]]),
    );
  });

  it("tells nothing for a pull request that fell off the first page and came back for the same reason", () => {
    const off = watchStep(baseline(ASKED), LOGIN, queueOf(), [], T2).next;
    const back = watchStep(off, LOGIN, queueOf(ASKED), [], T3);
    expect(back.told).toEqual([]);
  });

  it("tells a pull request that left the band for a review here at the head and came back at a new head", () => {
    const reviewed = [review("/r/1", HEAD)];
    const inProgress = watchStep(baseline(ASKED), LOGIN, queueOf(ASKED), reviewed, T2).next;
    const moved = watchStep(
      inProgress,
      LOGIN,
      queueOf(item({ requested: true, head: B })),
      reviewed,
      T3,
    );
    expect(moved.told).toEqual([told({ kind: "newCommits", head: B })]);
  });

  it("tells nothing when a review here is deleted and the pull request returns with the same reason", () => {
    const inProgress = watchStep(
      baseline(ASKED),
      LOGIN,
      queueOf(ASKED),
      [review("/r/1", HEAD)],
      T2,
    ).next;
    const deleted = watchStep(inProgress, LOGIN, queueOf(ASKED), [], T3);
    expect(deleted.told).toEqual([]);
  });

  it("compares the next success with the last successful check when a check fails in between", () => {
    // A failed check (gh, the network, the recents listing) makes no step: the watcher keeps
    // `previous` as it was, so what arrived during the failure is told at the next success.
    const last = baseline();
    const step = watchStep(last, LOGIN, queueOf(ASKED), [], T3);
    expect(step.told).toEqual([told(REQUESTED)]);
  });

  it("compares a sign-in as the same login with that login's last check, telling what arrived meanwhile", () => {
    const beforeSignOut = baseline(item({ pullRequest: OTHER, requested: true }));
    const step = watchStep(
      beforeSignOut,
      LOGIN,
      queueOf(item({ pullRequest: OTHER, requested: true }), ASKED),
      [],
      T4,
    );
    expect(step.told).toEqual([told(REQUESTED)]);
  });

  it("makes a baseline for another login and drops the old login's state", () => {
    const first = watchStep(baseline(), LOGIN, queueOf(ASKED), [], T2).next;
    expect(first.unseen.size).toBe(1);
    const other = watchStep(
      first,
      "lee",
      queueOf(item({ pullRequest: OTHER, requested: true })),
      [],
      T3,
    );
    expect(other.told).toEqual([]);
    expect(other.next).toEqual({
      login: "lee",
      at: T3,
      needsReview: new Map([[pullRequestKey(OTHER), REQUESTED]]),
      remembered: new Map([[pullRequestKey(OTHER), REQUESTED]]),
      unseen: new Map(),
    });
  });
});

describe("watchStep, the cases the table leaves out", () => {
  it("tells a second request at the same commit once the reader's submitted review there answered the first", () => {
    // Requested again at HEAD, the reader submits at HEAD (waiting), then the author asks once
    // more without pushing. The reason is the same `requestedAgain` at HEAD both times, so a
    // `remembered` that outlived the reader's own answer would hide a real new request.
    const mine = { state: "commented", at: "2026-12-07T10:00:00Z", commit: HEAD } as const;
    const again = item({ mine, requested: true });
    const answered = item({ mine: { ...mine, at: "2026-12-08T10:00:00Z" } });
    const first = watchStep(baseline(item({ mine })), LOGIN, queueOf(again), [], T2);
    expect(first.told).toEqual([told({ kind: "requestedAgain", head: HEAD })]);
    const waiting = watchStep(first.next, LOGIN, queueOf(answered), [], T3).next;
    const second = watchStep(waiting, LOGIN, queueOf({ ...answered, requested: true }), [], T4);
    expect(second.told).toEqual([told({ kind: "requestedAgain", head: HEAD })]);
  });

  it("tells a request withdrawn and asked again, seen in between as not the reader's", () => {
    const withdrawn = watchStep(baseline(ASKED), LOGIN, queueOf(item()), [], T2).next;
    const again = watchStep(withdrawn, LOGIN, queueOf(ASKED), [], T3);
    expect(again.told).toEqual([told(REQUESTED)]);
  });

  it("never tells or keeps a pull request whose standing puts it in no band", () => {
    const step = watchStep(baseline(), LOGIN, queueOf(item()), [], T2);
    expect(step.told).toEqual([]);
    expect(step.next.needsReview).toEqual(new Map());
    expect(step.next.remembered).toEqual(new Map());
  });

  it("tells a draft that enters the band like any other, and not again when it is marked ready", () => {
    const draft = watchStep(
      baseline(),
      LOGIN,
      queueOf(item({ requested: true, draft: true })),
      [],
      T2,
    );
    expect(draft.told).toEqual([told(REQUESTED)]);
    const ready = watchStep(draft.next, LOGIN, queueOf(ASKED), [], T3);
    expect(ready.told).toEqual([]);
  });

  it("keeps a told pull request unseen when its reason changes in the band, with the new reason and title, and tells nothing", () => {
    const mine = { state: "commented", at: "2026-12-07T10:00:00Z", commit: HEAD } as const;
    const first = watchStep(
      baseline(item({ mine })),
      LOGIN,
      queueOf(item({ mine, requested: true })),
      [],
      T2,
    );
    const pushed = item({ mine, requested: true, head: B, title: "Use websockets, take two" });
    const step = watchStep(first.next, LOGIN, queueOf(pushed), [], T3);
    expect(step.told).toEqual([]);
    expect(step.next.unseen).toEqual(
      new Map([
        [
          pullRequestKey(PR),
          told({ kind: "newCommits", head: B }, { title: "Use websockets, take two" }),
        ],
      ]),
    );
  });

  it("drops from unseen a pull request that left the band", () => {
    const first = watchStep(baseline(), LOGIN, queueOf(ASKED), [], T2).next;
    const reviewed = watchStep(first, LOGIN, queueOf(ASKED), [review("/r/1", HEAD)], T3);
    expect(reviewed.next.unseen).toEqual(new Map());
  });

  it("matches a pull request whatever the case GitHub spells its owner in", () => {
    const shouted = item({ requested: true, pullRequest: { ...PR, owner: "ACME" } });
    const step = watchStep(baseline(ASKED), LOGIN, queueOf(shouted), [], T2);
    expect(step.told).toEqual([]);
  });
});

describe("watchStep, the remembered reasons", () => {
  function key(number: number): PullRequestKey {
    return pullRequestKey(githubPullRequestOf({ owner: "acme", repo: "widget" }, number));
  }

  /** A state that remembers `REMEMBERED_MAX` pull requests, #1000 the oldest. */
  function full(): SeenQueue {
    const remembered = new Map<PullRequestKey, NeedsReviewReason>();
    for (let n = 1000; n < 1000 + REMEMBERED_MAX; n++) {
      remembered.set(key(n), REQUESTED);
    }
    return { login: LOGIN, at: T1, needsReview: new Map(), remembered, unseen: new Map() };
  }

  it("keeps the newest 500, dropping the oldest", () => {
    const step = watchStep(full(), LOGIN, queueOf(ASKED), [], T2);
    expect(step.next.remembered.size).toBe(REMEMBERED_MAX);
    expect(step.next.remembered.has(pullRequestKey(PR))).toBe(true);
    expect(step.next.remembered.has(key(1000))).toBe(false);
    expect(step.next.remembered.has(key(1001))).toBe(true);
  });

  it("counts a pull request in the band now as the newest, however long ago it was first remembered", () => {
    const oldest = item({
      requested: true,
      pullRequest: githubPullRequestOf({ owner: "acme", repo: "widget" }, 1000),
    });
    const step = watchStep(full(), LOGIN, queueOf(oldest, ASKED), [], T2);
    expect(step.told).toEqual([told(REQUESTED)]);
    expect(step.next.remembered.has(key(1000))).toBe(true);
    expect(step.next.remembered.has(key(1001))).toBe(false);
  });
});

describe("seenByReader", () => {
  it("clears unseen and keeps the baseline when no newer answer is held", () => {
    const first = watchStep(baseline(), LOGIN, queueOf(ASKED), [], T2).next;
    expect(seenByReader(first, null, [])).toEqual({ ...first, unseen: new Map() });
    expect(seenByReader(first, { queue: queueOf(), at: T2 }, [])).toEqual({
      ...first,
      unseen: new Map(),
    });
  });

  it("folds in a newer answer without telling it, so the next check does not tell what the reader saw", () => {
    const seen = seenByReader(baseline(), { queue: queueOf(ASKED), at: T2 }, []);
    expect(seen).toEqual({
      login: LOGIN,
      at: T2,
      needsReview: new Map([[pullRequestKey(PR), REQUESTED]]),
      remembered: new Map([[pullRequestKey(PR), REQUESTED]]),
      unseen: new Map(),
    });
    expect(watchStep(seen, LOGIN, queueOf(ASKED), [], T3).told).toEqual([]);
  });
});

describe("tellPlan", () => {
  const one = [told(REQUESTED)];

  it("notifies and counts when something is told and no Reviewer window is focused", () => {
    expect(tellPlan(one, 2, false)).toEqual({
      notify: { title: "Review requested", body: `acme/widget #482: ${TITLE}` },
      badge: "2",
    });
  });

  it("only counts while a Reviewer window is focused", () => {
    expect(tellPlan(one, 1, true)).toEqual({ notify: null, badge: "1" });
  });

  it("says nothing loudly when nothing is told, and clears the count when nothing is unseen", () => {
    expect(tellPlan([], 3, false)).toEqual({ notify: null, badge: "3" });
    expect(tellPlan([], 0, false)).toEqual({ notify: null, badge: "" });
  });
});

describe("notificationText", () => {
  const retry = told(REQUESTED, { pullRequest: API, title: "Retry uploads with backoff" });

  it("names one first request", () => {
    expect(notificationText([retry])).toEqual({
      title: "Review requested",
      body: "acme/api #91: Retry uploads with backoff",
    });
  });

  it("names one request again", () => {
    expect(
      notificationText([{ ...retry, reason: { kind: "requestedAgain", head: HEAD } }]),
    ).toEqual({
      title: "Review requested again",
      body: "acme/api #91: Retry uploads with backoff",
    });
  });

  it("names one pull request with new commits", () => {
    expect(notificationText([{ ...retry, reason: { kind: "newCommits", head: HEAD } }])).toEqual({
      title: "New commits to review",
      body: "acme/api #91: Retry uploads with backoff",
    });
  });

  it("lists two, one line each", () => {
    expect(notificationText([retry, told(REQUESTED)])).toEqual({
      title: "2 pull requests need your review",
      body: `acme/api #91: Retry uploads with backoff\nacme/widget #482: ${TITLE}`,
    });
  });

  it("names the first two of three or more and counts the rest", () => {
    const third = told(REQUESTED, { pullRequest: OTHER });
    expect(notificationText([retry, told(REQUESTED), third])).toEqual({
      title: "3 pull requests need your review",
      body: "acme/api #91, acme/widget #482 and 1 more",
    });
    expect(notificationText([retry, told(REQUESTED), third, third]).body).toBe(
      "acme/api #91, acme/widget #482 and 2 more",
    );
  });

  it("cuts a 1024-character title to 80 characters ending in an ellipsis", () => {
    const long = told(REQUESTED, { pullRequest: API, title: "x".repeat(1024) });
    expect(notificationText([long]).body).toBe(`acme/api #91: ${"x".repeat(79)}…`);
  });

  it("takes control and direction characters out of a title, and puts a line break's place as a space", () => {
    const tricky = told(REQUESTED, {
      pullRequest: API,
      title: "Fix‮ gnirts\u0007 the⁦ parser\nfor real\u001B[31m",
    });
    expect(notificationText([tricky]).body).toBe(
      "acme/api #91: Fix gnirts the parser for real[31m",
    );
  });

  it("keeps the body under 256 bytes of UTF-8, cutting the last title first", () => {
    // Line one is 29 bytes, the line break 1, line two's name and colon 16: 46 bytes. Under 256
    // leaves 209 for the second title, which is 80 three-byte characters (240 bytes): 68 of them
    // and the three-byte ellipsis fit (207), 69 would not (210).
    const short = told(REQUESTED, { title: "Short title" });
    const wide = told(REQUESTED, { pullRequest: OTHER, title: "語".repeat(80) });
    const body = notificationText([short, wide]).body;
    expect(body).toBe(`acme/widget #482: Short title\nacme/widget #7: ${"語".repeat(68)}…`);
    expect(utf8Bytes(body)).toBe(253);
  });

  it("cuts the first title too once the last is gone, and never splits a character", () => {
    const wide = told(REQUESTED, { title: "😀".repeat(80) });
    const wider = told(REQUESTED, { pullRequest: OTHER, title: "😀".repeat(80) });
    const body = notificationText([wide, wider]).body;
    // The second title is dropped with its colon; the first keeps what fits beside both names:
    // 255 - 18 ("acme/widget #482: ") - 15 ("\nacme/widget #7") - 3 (the ellipsis) = 219 bytes,
    // 54 four-byte characters.
    expect(body).toBe(`acme/widget #482: ${"😀".repeat(54)}…\nacme/widget #7`);
    expect(utf8Bytes(body)).toBeLessThan(256);
  });

  it("keeps one long multi-byte title under the limit", () => {
    const body = notificationText([told(REQUESTED, { title: "😀".repeat(80) })]).body;
    // 255 - 18 - 3 = 234 bytes: 58 four-byte characters.
    expect(body).toBe(`acme/widget #482: ${"😀".repeat(58)}…`);
  });
});

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}
