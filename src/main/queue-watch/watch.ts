import { DEVELOPER_SIGNED } from "../../shared/developer-signed";
import type { RecentReview } from "../../shared/review-ipc";
import type { QueueWatchPaused, QueueWatchStatus } from "../../shared/queue-watch-ipc";
import type { GitHubQueue } from "../../shared/github-ipc";
import {
  seenByReader,
  watchStep,
  type SeenQueue,
  type ToldPullRequest,
} from "../../shared/queue-watch";
import type { QueueWatchEvery } from "../../shared/settings";
import type { QueueLogin, QueueReads } from "../github/queue";
import type { Teller } from "./tell";

// Main's background check of the review queue: while the reader has chosen an interval, ask GitHub
// for their queue every so often and tell them when a pull request starts needing their review.
// What counts as news is `shared/queue-watch.ts`'s (`watchStep`), and how they are told is
// `tell.ts`'s; this module decides only when to ask and what to keep. Electron-free, with the
// clock and the scheduler injected, so every rule below is a test (`watch.test.ts`) that moves a
// fake clock; `handlers.ts` binds it to `setTimeout` and to `powerMonitor`.
//
// **Main, not the window.** The window's stores die with the window, and macOS keeps Reviewer
// running with no window open, which is exactly when the reader is elsewhere and wants to hear.
// A hidden page is throttled too. Main owns the queue's reader and its memo already
// (`github/queue.ts`), so the check is one more caller of it: no new request shape, no new
// GraphQL document, no new `gh` command line.
//
// **The rule it reverses, and why both halves are answered.** The window asks GitHub "never on a
// timer", for two reasons: anonymous rate limits, and "a window nobody is looking at asks
// nothing". The first does not bind the queue, which is asked only as the reader's `gh`, signed
// in, and never anonymously (`connection.ts`'s `queueAsk`: with no gh ready there is nobody, and
// no request). The second is what the reader asked to reverse, and only they can: the check is
// off until they choose an interval in Settings, and the window itself still asks on no timer.
//
// **One check at a time, the next due one interval after the last one ended.** Never
// `setInterval`: there is one pending wake at most, armed again only when a check has its answer,
// so a slow answer (gh waiting on its keychain, a network that went away) delays the next check
// instead of stacking asks behind it. An interval check may be answered from the memo
// (`QUEUE_MEMO_MS`), so the window's own ask a moment earlier is the same request.
//
// **Asleep, locked, awake.** A suspend or a screen lock cancels the pending check, and nothing is
// armed while either holds. When both have cleared, one check is armed `WAKE_DELAY_MS` later, for
// the network to come back, asked past the memo (`fresh`), and the cadence continues from its end.
// A Mac that slept for an hour checks once on waking, not six times; a resume and an unlock a
// second apart are one check, because arming replaces what is pending.
//
// **What is kept, and for how long.** The last successful check's `SeenQueue`, the time of it, and
// whether the last ask found nobody to ask as, in memory for the launch: the first check after a
// launch is a baseline that tells nothing (`watchStep`), so nothing here outlives the process and
// nothing is written to disk. A failed check keeps it all, so the next success compares with the
// last one and tells what arrived between. Turning the check off forgets it, clears the Dock's
// count, and drops an answer still on its way.
//
// **Never on an exposed run** (`github/exposure.ts`): nothing is armed and nothing asked, and the
// status says so; `queueAsk` would find nobody there anyway, since gh is not run at all.
//
// **Seen.** When the window says the reader is looking at the start screen, the count clears and
// the queue the window drew (the memo's newest answer, `peek`, no request) becomes the baseline
// if it is newer than the last check (`seenByReader`), so what the reader saw arrive on screen is
// not told at the next check. It never sends `changed`: the window sends `seen` when it hears
// `changed`, and one that did would loop.

/** An interval the reader can choose, off aside. */
export type WatchInterval = Exclude<QueueWatchEvery, "off">;

const MINUTE_MS = 60_000;

/** How long after a wake the one check runs: long enough for Wi-Fi to join and the VPN to come
 * up, short enough that the reader back at the desk hears within a few seconds of the window. */
export const WAKE_DELAY_MS = 10_000;

export function intervalMs(every: WatchInterval): number {
  switch (every) {
    case "5m":
      return 5 * MINUTE_MS;
    case "10m":
      return 10 * MINUTE_MS;
    case "30m":
      return 30 * MINUTE_MS;
  }
}

/** What holds the check while it lasts: the Mac asleep, or its screen locked. */
export type SleepCause = "suspend" | "lock";

export type WatchDeps = {
  /** The queue, through the reader `github/handlers.ts` lends out. */
  queue: QueueReads;
  /** The reviews made here, as the start screen joins them, or null when the listing failed. */
  recents: () => Promise<readonly RecentReview[] | null>;
  teller: Pick<Teller, "tell" | "announce" | "clear" | "delivery">;
  /** Tells the window the status changed (`queue-watch:changed`). Carries nothing. */
  changed: () => void;
  /** Whether this run is exposed to another program (`github/exposure.ts`). */
  exposed: () => boolean;
  /** Review automatically (`auto-review.ts`): what a successful check told, with its queue and
   * the reviews it was joined with. */
  consider: (
    told: readonly ToldPullRequest[],
    queue: GitHubQueue,
    recents: readonly RecentReview[],
  ) => void;
  now: () => number;
  /** Runs `run` once, `ms` from now; answers a function that cancels it. */
  schedule: (run: () => void, ms: number) => () => void;
};

export type QueueWatch = {
  /** The interval at launch: on starts checking at once, and says nothing to the reader. */
  start: (every: QueueWatchEvery) => void;
  /** The reader chose an interval in Settings. Off to on also announces (`Teller.announce`). */
  configure: (every: QueueWatchEvery) => void;
  asleep: (cause: SleepCause) => void;
  awake: (cause: SleepCause) => void;
  /** The reader is looking at the start screen. */
  seen: () => Promise<QueueWatchStatus>;
  status: () => QueueWatchStatus;
};

/** Where the check is, as one closed union: off; on with nothing pending (asleep, locked, or an
 * exposed run); one check pending; one check out, numbered so an answer that a later check or a
 * turn off replaced is dropped. */
type Phase =
  | { kind: "off" }
  | { kind: "idle"; every: WatchInterval }
  | { kind: "waiting"; every: WatchInterval; due: number; fresh: boolean; cancel: () => void }
  | { kind: "checking"; every: WatchInterval; run: number };

/** The last successful check, and the login it was asked as, which `peek` takes. */
type Known = { login: QueueLogin; seen: SeenQueue };

export function createQueueWatch(deps: WatchDeps): QueueWatch {
  let phase: Phase = { kind: "off" };
  let known: Known | null = null;
  let noGh = false;
  let checks = 0;
  /** When the last check ended, which the next interval counts from. */
  let lastEnded = 0;
  const holding = new Set<SleepCause>();

  const paused = (): QueueWatchPaused | null => {
    if (phase.kind === "off") {
      return null;
    }
    if (deps.exposed()) {
      return "exposed";
    }
    return noGh ? "noGh" : null;
  };

  const status = (): QueueWatchStatus => ({
    every: phase.kind === "off" ? "off" : phase.every,
    paused: paused(),
    delivery: deps.teller.delivery(),
    developerSigned: DEVELOPER_SIGNED,
    lastCheck: known === null ? null : new Date(known.seen.at).toISOString(),
    unseen: known === null ? [] : [...known.seen.unseen.values()].map((told) => told.pullRequest),
  });

  /** What `changed` tells the window about, as one comparable string: why it is paused, what is
   * unseen, and whether any check has an answer yet. The last is there for Settings' row, which
   * says "hasn't heard back from GitHub yet" until one has; without it the first check, which
   * tells nothing, sent nothing, and a row open while it ran kept saying so whenever the window's
   * read of the status (on `configure`'s own `changed`) landed before the answer. That is a race,
   * and a quick memo answer usually wins it, so the driver's banner scenario, which holds the
   * row's line, passed on a build without this too. The time of each later check is left out:
   * sending `changed` for a quiet check would have the window ask again every interval for an
   * answer that only moves a "minutes ago". */
  const shown = (): string => {
    const now = status();
    return JSON.stringify([now.paused, now.unseen, now.lastCheck === null]);
  };

  /** Arms the one pending check `ms` from now, replacing any, or nothing while the check is held. */
  const arm = (every: WatchInterval, ms: number, fresh: boolean): void => {
    if (phase.kind === "waiting") {
      phase.cancel();
    }
    if (holding.size > 0 || deps.exposed()) {
      phase = { kind: "idle", every };
      return;
    }
    const cancel = deps.schedule(() => {
      if (phase.kind === "waiting") {
        void check(phase.every, phase.fresh);
      }
    }, ms);
    phase = { kind: "waiting", every, due: deps.now() + ms, fresh, cancel };
  };

  const current = (run: number): boolean => phase.kind === "checking" && phase.run === run;

  const check = async (every: WatchInterval, fresh: boolean): Promise<void> => {
    checks += 1;
    const run = checks;
    phase = { kind: "checking", every, run };
    const before = shown();
    let toldAny = false;
    try {
      const asked = await deps.queue.ask(fresh);
      // Turned off, or replaced by a later check, while the ask was out: the answer is no one's.
      if (!current(run)) {
        return;
      }
      if (asked.kind === "nobody") {
        noGh = true;
      } else if (asked.answer.ok) {
        noGh = false;
        const recents = await deps.recents();
        // A listing that failed would drop the reviews made here from the join and move pull
        // requests into the band that are not there: no step, as for any failed check.
        if (recents !== null && current(run)) {
          const step = watchStep(
            known?.seen ?? null,
            asked.login,
            asked.answer.value,
            recents,
            deps.now(),
          );
          known = { login: asked.login, seen: step.next };
          toldAny = step.told.length > 0;
          deps.teller.tell(step.told, step.next.unseen.size);
          deps.consider(step.told, asked.answer.value, recents);
        }
      }
    } catch (error) {
      console.error("The background check of the review queue failed:", error);
    }
    if (!current(run) || phase.kind !== "checking") {
      return;
    }
    lastEnded = deps.now();
    arm(phase.every, intervalMs(phase.every), false);
    if (toldAny || shown() !== before) {
      deps.changed();
    }
  };

  const turnOn = (every: WatchInterval, byReader: boolean): void => {
    if (byReader && !deps.exposed()) {
      deps.teller.announce();
    }
    if (holding.size > 0 || deps.exposed()) {
      phase = { kind: "idle", every };
      return;
    }
    void check(every, false);
  };

  /** `byReader` for a choice made in Settings, which announces and tells the window; false at
   * launch, when the window asks the status itself. */
  const configure = (next: QueueWatchEvery, byReader: boolean): void => {
    if (next === "off") {
      if (phase.kind === "off") {
        return;
      }
      if (phase.kind === "waiting") {
        phase.cancel();
      }
      phase = { kind: "off" };
      known = null;
      noGh = false;
      deps.teller.clear();
      deps.changed();
      return;
    }
    switch (phase.kind) {
      case "off":
        turnOn(next, byReader);
        if (byReader) {
          deps.changed();
        }
        return;
      case "idle":
      case "checking":
        phase = { ...phase, every: next };
        return;
      case "waiting":
        if (phase.fresh) {
          // A wake's check keeps its time; the cadence after it is the new one.
          phase = { ...phase, every: next };
        } else if (phase.every !== next) {
          arm(next, Math.max(0, lastEnded + intervalMs(next) - deps.now()), false);
        }
        break;
    }
  };

  return {
    start: (every) => configure(every, false),
    configure: (every) => configure(every, true),
    asleep: (cause) => {
      holding.add(cause);
      if (phase.kind === "waiting") {
        phase.cancel();
        phase = { kind: "idle", every: phase.every };
      }
    },
    awake: (cause) => {
      if (!holding.delete(cause) || holding.size > 0) {
        return;
      }
      if (phase.kind === "idle" || phase.kind === "waiting") {
        arm(phase.every, WAKE_DELAY_MS, true);
      }
    },
    seen: async () => {
      deps.teller.clear();
      const before = known;
      if (before !== null) {
        const recents = await deps.recents();
        // Off, or another login's check, while the listing was read: what this was about is gone.
        if (known !== null && known.login === before.login) {
          const answer = recents === null ? null : deps.queue.peek(before.login);
          known = { ...known, seen: seenByReader(known.seen, answer, recents ?? []) };
        }
      }
      return status();
    },
    status,
  };
}
