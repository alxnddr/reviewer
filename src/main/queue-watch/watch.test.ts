import { describe, expect, it, vi } from "vitest";
import type { GitHubQueue, GitHubQueueItem, GitHubResult } from "../../shared/github-ipc";
import { githubPullRequestOf } from "../../shared/pull-request";
import { HEAD, OTHER, item, review } from "../../shared/queue-fixtures";
import type { QueueAnswer, ToldPullRequest } from "../../shared/queue-watch";
import { QueueWatchStatus } from "../../shared/queue-watch-ipc";
import type { RecentReview } from "../../shared/review-ipc";
import { QueueLogin, type QueueCheck } from "../github/queue";
import { createQueueWatch, intervalMs, WAKE_DELAY_MS, type WatchDeps } from "./watch";

// The background check's timing and memory (`watch.ts`), on a fake clock and a fake scheduler: no
// timer runs, no GitHub is asked, no notification is shown. The queue is a list of answers the
// test hands out one ask at a time, so a slow answer is one the test has not handed out yet.

const SAM = QueueLogin.parse("sam");
const KIM = QueueLogin.parse("kim");
const TEN_MINUTES = intervalMs("10m");
const ASKED = item({ requested: true });
const ASKED_OTHER = item({ pullRequest: OTHER, requested: true, title: "Retry uploads" });

function queueOf(...items: GitHubQueueItem[]): GitHubQueue {
  return { items, total: items.length };
}

/** One answer to the queue: GitHub's, for `login`. */
function answered(queue: GitHubQueue, login = SAM): QueueCheck {
  return { kind: "asked", login, answer: { ok: true, value: queue } };
}

function failed(): QueueCheck {
  const answer: GitHubResult<GitHubQueue> = { ok: false, failure: { code: "network" } };
  return { kind: "asked", login: SAM, answer };
}

type Pending = { at: number; run: () => void; live: boolean };

/** A clock and a scheduler that run nothing until the test moves time. */
function fakeTime() {
  let now = 1_000_000;
  const pending: Pending[] = [];
  return {
    now: () => now,
    schedule: (run: () => void, ms: number) => {
      const entry: Pending = { at: now + ms, run, live: true };
      pending.push(entry);
      return () => {
        entry.live = false;
      };
    },
    /** How many wakes are armed and not cancelled. */
    armed: () => pending.filter((entry) => entry.live).length,
    /** When the one armed wake is due, from now. */
    dueIn: () => {
      const live = pending.filter((entry) => entry.live);
      return live.length === 1 && live[0] !== undefined ? live[0].at - now : null;
    },
    /** Moves the clock `ms` on, running each wake that comes due on the way, in order. */
    advance: async (ms: number) => {
      const end = now + ms;
      for (;;) {
        const next = pending
          .filter((entry) => entry.live && entry.at <= end)
          .toSorted((a, b) => a.at - b.at)[0];
        if (next === undefined) {
          break;
        }
        now = next.at;
        next.live = false;
        next.run();
        await settle();
      }
      now = end;
    },
  };
}

/** Lets every promise the watcher is waiting on run. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) {
    await Promise.resolve();
  }
}

/** A queue that answers each ask with the next answer the test hands out, recording `fresh`. */
function queueDouble() {
  const asks: boolean[] = [];
  const waiting: ((check: QueueCheck) => void)[] = [];
  let peeked: QueueAnswer | null = null;
  return {
    asks,
    reads: {
      ask: (fresh: boolean) => {
        asks.push(fresh);
        return new Promise<QueueCheck>((resolve) => {
          waiting.push(resolve);
        });
      },
      peek: () => peeked,
    },
    /** Answers the oldest ask still out. */
    answer: async (check: QueueCheck) => {
      const next = waiting.shift();
      if (next === undefined) {
        throw new Error("no ask is out");
      }
      next(check);
      await settle();
    },
    out: () => waiting.length,
    setPeek: (answer: QueueAnswer | null) => {
      peeked = answer;
    },
  };
}

function setup(options: { exposed?: boolean; recents?: RecentReview[] | null } = {}) {
  const time = fakeTime();
  const queue = queueDouble();
  const told: { told: readonly ToldPullRequest[]; unseen: number }[] = [];
  const teller = {
    tell: vi.fn((list: readonly ToldPullRequest[], unseen: number) => {
      told.push({ told: list, unseen });
    }),
    announce: vi.fn(),
    clear: vi.fn(),
    delivery: () => ({ kind: "untried" }) as const,
  };
  const changed = vi.fn();
  let recents: RecentReview[] | null = options.recents === undefined ? [] : options.recents;
  const deps: WatchDeps = {
    queue: queue.reads,
    recents: () => Promise.resolve(recents),
    teller,
    changed,
    exposed: () => options.exposed === true,
    consider: () => {},
    now: time.now,
    schedule: time.schedule,
  };
  const watch = createQueueWatch(deps);
  return {
    watch,
    time,
    queue,
    teller,
    told,
    changed,
    setRecents: (next: RecentReview[] | null) => {
      recents = next;
    },
    /** The pull requests each check told about, as `owner/repo#n`. */
    toldNames: () =>
      told.map((entry) =>
        entry.told.map(
          (pr) => `${pr.pullRequest.owner}/${pr.pullRequest.repo}#${pr.pullRequest.number}`,
        ),
      ),
  };
}

/** Starts the watch at ten minutes and answers its first check (the baseline) with `queue`. */
async function started(queue: GitHubQueue, options: Parameters<typeof setup>[0] = {}) {
  const rig = setup(options);
  rig.watch.start("10m");
  await rig.queue.answer(answered(queue));
  return rig;
}

describe("the cadence", () => {
  it("checks once at start, tells nothing on that baseline, and arms the next check one interval on", async () => {
    const rig = setup();
    rig.watch.start("10m");
    expect(rig.queue.asks).toEqual([false]);
    await rig.queue.answer(answered(queueOf(ASKED)));
    expect(rig.told).toEqual([{ told: [], unseen: 0 }]);
    expect(rig.time.dueIn()).toBe(TEN_MINUTES);
    expect(rig.teller.announce).not.toHaveBeenCalled();
  });

  it("tells a pull request that newly needs review once, and not again at the next checks", async () => {
    const rig = await started(queueOf(ASKED));
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED_OTHER, ASKED)));
    expect(rig.toldNames()).toEqual([[], ["acme/widget#7"], [], []]);
    expect(rig.told.map((entry) => entry.unseen)).toEqual([0, 1, 1, 1]);
    expect(rig.queue.asks).toEqual([false, false, false, false]);
  });

  it("never stacks a second ask behind a slow answer, and counts the next interval from its end", async () => {
    const rig = await started(queueOf(ASKED));
    await rig.time.advance(TEN_MINUTES);
    expect(rig.queue.out()).toBe(1);
    // An hour passes with the answer still out: no wake is armed, so nothing more is asked.
    await rig.time.advance(6 * TEN_MINUTES);
    expect(rig.queue.asks).toHaveLength(2);
    expect(rig.time.armed()).toBe(0);
    await rig.queue.answer(answered(queueOf(ASKED)));
    expect(rig.time.armed()).toBe(1);
    expect(rig.time.dueIn()).toBe(TEN_MINUTES);
  });

  it("keeps the last successful check through a failure, and tells what arrived meanwhile", async () => {
    const rig = await started(queueOf(ASKED));
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(failed());
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    expect(rig.toldNames()).toEqual([[], ["acme/widget#7"]]);
    expect(rig.time.dueIn()).toBe(TEN_MINUTES);
  });

  it("makes no step when the reviews here cannot be listed, since the band needs them", async () => {
    const rig = await started(queueOf(ASKED));
    rig.setRecents(null);
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    expect(rig.toldNames()).toEqual([[]]);
    rig.setRecents([]);
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    expect(rig.toldNames()).toEqual([[], ["acme/widget#7"]]);
  });

  it("re-arms from the last check's end when the reader picks another interval", async () => {
    const rig = await started(queueOf(ASKED));
    await rig.time.advance(2 * 60_000);
    rig.watch.configure("5m");
    expect(rig.time.dueIn()).toBe(3 * 60_000);
    rig.watch.configure("30m");
    expect(rig.time.dueIn()).toBe(intervalMs("30m") - 2 * 60_000);
    expect(rig.time.armed()).toBe(1);
    expect(rig.teller.announce).not.toHaveBeenCalled();
  });
});

describe("sleep and lock", () => {
  it("asks nothing while the Mac sleeps, then once, fresh, ten seconds after it wakes", async () => {
    const rig = await started(queueOf(ASKED));
    rig.watch.asleep("suspend");
    expect(rig.time.armed()).toBe(0);
    await rig.time.advance(6 * TEN_MINUTES);
    expect(rig.queue.asks).toEqual([false]);
    rig.watch.awake("suspend");
    expect(rig.time.dueIn()).toBe(WAKE_DELAY_MS);
    await rig.time.advance(WAKE_DELAY_MS);
    expect(rig.queue.asks).toEqual([false, true]);
    await rig.queue.answer(answered(queueOf(ASKED)));
    expect(rig.time.dueIn()).toBe(TEN_MINUTES);
  });

  it("checks once, not in a burst, when a wake and an unlock come together", async () => {
    const rig = await started(queueOf(ASKED));
    rig.watch.asleep("lock");
    rig.watch.asleep("suspend");
    await rig.time.advance(6 * TEN_MINUTES);
    rig.watch.awake("suspend");
    // Woken, still locked: nothing armed until the reader unlocks.
    expect(rig.time.armed()).toBe(0);
    await rig.time.advance(3_000);
    rig.watch.awake("lock");
    await rig.time.advance(WAKE_DELAY_MS + TEN_MINUTES - 1);
    expect(rig.queue.asks).toEqual([false, true]);
    expect(rig.time.armed()).toBe(0);
  });

  it("does not arm a wake check for a wake it never saw the sleep of", async () => {
    const rig = await started(queueOf(ASKED));
    rig.watch.awake("lock");
    expect(rig.time.dueIn()).toBe(TEN_MINUTES);
  });

  it("lets a check that was out when the Mac slept finish, and arms nothing after it until the wake", async () => {
    const rig = await started(queueOf(ASKED));
    await rig.time.advance(TEN_MINUTES);
    rig.watch.asleep("suspend");
    await rig.queue.answer(answered(queueOf(ASKED)));
    expect(rig.time.armed()).toBe(0);
    rig.watch.awake("suspend");
    expect(rig.time.dueIn()).toBe(WAKE_DELAY_MS);
  });
});

describe("who is asked about", () => {
  it("takes a new login's first answer as its baseline and drops the old login's state", async () => {
    const rig = await started(queueOf(ASKED));
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER), KIM));
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER), KIM));
    expect(rig.toldNames()).toEqual([[], [], []]);
  });

  it("pauses while there is nobody to ask as, keeps the baseline, and says so", async () => {
    const rig = await started(queueOf(ASKED));
    // The baseline's own `changed` (a first answer) is not what this is about.
    rig.changed.mockClear();
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer({ kind: "nobody" });
    expect(rig.watch.status().paused).toBe("noGh");
    expect(rig.changed).toHaveBeenCalledTimes(1);
    expect(rig.time.dueIn()).toBe(TEN_MINUTES);
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    expect(rig.watch.status().paused).toBeNull();
    expect(rig.toldNames()).toEqual([[], ["acme/widget#7"]]);
  });

  it("never asks on an exposed run, announces nothing, and says why", async () => {
    const rig = setup({ exposed: true });
    rig.watch.configure("5m");
    await rig.time.advance(6 * TEN_MINUTES);
    rig.watch.asleep("suspend");
    rig.watch.awake("suspend");
    await rig.time.advance(6 * TEN_MINUTES);
    expect(rig.queue.asks).toEqual([]);
    expect(rig.teller.announce).not.toHaveBeenCalled();
    expect(rig.watch.status()).toEqual({
      every: "5m",
      paused: "exposed",
      delivery: { kind: "untried" },
      developerSigned: false,
      lastCheck: null,
      unseen: [],
    });
  });
});

describe("on and off", () => {
  it("announces when the reader turns it on, and checks at once", () => {
    const rig = setup();
    rig.watch.configure("10m");
    expect(rig.teller.announce).toHaveBeenCalledTimes(1);
    expect(rig.queue.asks).toEqual([false]);
    expect(rig.changed).toHaveBeenCalledTimes(1);
  });

  it("stops, forgets, clears the Dock and drops an answer still out when turned off", async () => {
    const rig = await started(queueOf(ASKED));
    await rig.time.advance(TEN_MINUTES);
    rig.watch.configure("off");
    expect(rig.teller.clear).toHaveBeenCalledTimes(1);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    expect(rig.toldNames()).toEqual([[]]);
    expect(rig.time.armed()).toBe(0);
    expect(rig.watch.status()).toEqual({
      every: "off",
      paused: null,
      delivery: { kind: "untried" },
      developerSigned: false,
      lastCheck: null,
      unseen: [],
    });
    // On again: a new baseline, so what arrived while it was off is not news.
    rig.watch.configure("10m");
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    expect(rig.toldNames()).toEqual([[], []]);
  });

  it("keeps nothing of an answer that arrives after it was turned off and on again", async () => {
    const rig = await started(queueOf(ASKED));
    await rig.time.advance(TEN_MINUTES);
    rig.watch.configure("off");
    rig.watch.configure("10m");
    // The ask from before the turn off answers first, with nobody to ask as; then the new one.
    await rig.queue.answer({ kind: "nobody" });
    expect(rig.watch.status().paused).toBeNull();
    await rig.queue.answer(answered(queueOf(ASKED)));
    expect(rig.watch.status().paused).toBeNull();
    expect(rig.time.armed()).toBe(1);
  });

  it("stays off at a launch with it off, asking nothing", async () => {
    const rig = setup();
    rig.watch.start("off");
    await rig.time.advance(6 * TEN_MINUTES);
    expect(rig.queue.asks).toEqual([]);
    expect(rig.changed).not.toHaveBeenCalled();
  });
});

describe("what the window is told", () => {
  it("sends changed once the first check has an answer, so an open Settings row stops saying none has", async () => {
    const rig = setup();
    rig.watch.configure("10m");
    expect(rig.changed).toHaveBeenCalledTimes(1);
    expect(rig.watch.status().lastCheck).toBeNull();
    await rig.queue.answer(answered(queueOf(ASKED)));
    expect(rig.changed).toHaveBeenCalledTimes(2);
    expect(rig.watch.status().lastCheck).not.toBeNull();
  });

  it("does not send it for a first check that failed, which leaves nothing new to say", async () => {
    const rig = setup();
    rig.watch.start("10m");
    await rig.queue.answer(failed());
    expect(rig.changed).not.toHaveBeenCalled();
  });

  it("sends changed after a check that told something, and not after a quiet one", async () => {
    const rig = await started(queueOf(ASKED));
    // The baseline: the first answer the window has not heard of.
    expect(rig.changed).toHaveBeenCalledTimes(1);
    rig.changed.mockClear();
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED)));
    expect(rig.changed).not.toHaveBeenCalled();
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    expect(rig.changed).toHaveBeenCalledTimes(1);
  });

  it("answers the status with the last check's time and the pull requests told and not seen", async () => {
    const rig = await started(queueOf(ASKED));
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    expect(rig.watch.status()).toEqual({
      every: "10m",
      paused: null,
      delivery: { kind: "untried" },
      developerSigned: false,
      lastCheck: new Date(rig.time.now()).toISOString(),
      unseen: [OTHER],
    });
  });

  it("answers only statuses the wire accepts, which main parses on the way out", async () => {
    const statuses: QueueWatchStatus[] = [];
    const rig = setup();
    statuses.push(rig.watch.status());
    rig.watch.start("5m");
    await rig.queue.answer(answered(queueOf(ASKED)));
    await rig.time.advance(intervalMs("5m"));
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    statuses.push(rig.watch.status());
    await rig.time.advance(intervalMs("5m"));
    await rig.queue.answer({ kind: "nobody" });
    statuses.push(rig.watch.status(), setup({ exposed: true }).watch.status());
    for (const status of statuses) {
      expect(QueueWatchStatus.parse(status)).toEqual(status);
    }
    expect(statuses.map((status) => [status.every, status.paused, status.unseen.length])).toEqual([
      ["off", null, 0],
      ["5m", null, 1],
      ["5m", "noGh", 1],
      ["off", null, 0],
    ]);
  });

  it("on seen, clears the Dock without sending changed, and does not tell later what the reader saw on screen", async () => {
    const rig = await started(queueOf(ASKED));
    const third = githubPullRequestOf({ owner: "acme", repo: "api" }, 91);
    const thirdItem = item({ pullRequest: third, requested: true });
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    rig.changed.mockClear();
    // The window asked the queue after that check and drew the third pull request.
    rig.queue.setPeek({ queue: queueOf(ASKED, ASKED_OTHER, thirdItem), at: rig.time.now() + 1 });
    await rig.time.advance(1);
    const status = await rig.watch.seen();
    expect(status.unseen).toEqual([]);
    expect(rig.teller.clear).toHaveBeenCalledTimes(1);
    expect(rig.changed).not.toHaveBeenCalled();
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER, thirdItem)));
    expect(rig.toldNames()).toEqual([[], ["acme/widget#7"], []]);
  });

  it("joins the reviews made here, so a pull request reviewed here at its head is not news", async () => {
    const rig = await started(queueOf(ASKED), {
      recents: [review("/r/old.reviewer.json", HEAD, undefined, OTHER)],
    });
    await rig.time.advance(TEN_MINUTES);
    await rig.queue.answer(answered(queueOf(ASKED, ASKED_OTHER)));
    expect(rig.toldNames()).toEqual([[], []]);
  });
});
