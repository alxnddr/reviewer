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

export type WatchInterval = Exclude<QueueWatchEvery, "off">;

const MINUTE_MS = 60_000;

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

export type SleepCause = "suspend" | "lock";

export type WatchDeps = {
  queue: QueueReads;
  recents: () => Promise<readonly RecentReview[] | null>;
  teller: Pick<Teller, "tell" | "announce" | "clear" | "delivery">;
  changed: () => void;
  exposed: () => boolean;
  consider: (
    told: readonly ToldPullRequest[],
    queue: GitHubQueue,
    recents: readonly RecentReview[],
  ) => void;
  now: () => number;
  schedule: (run: () => void, ms: number) => () => void;
};

export type QueueWatch = {
  start: (every: QueueWatchEvery) => void;
  configure: (every: QueueWatchEvery) => void;
  asleep: (cause: SleepCause) => void;
  awake: (cause: SleepCause) => void;
  seen: () => Promise<QueueWatchStatus>;
  status: () => QueueWatchStatus;
};

type Phase =
  | { kind: "off" }
  | { kind: "idle"; every: WatchInterval }
  | { kind: "waiting"; every: WatchInterval; due: number; fresh: boolean; cancel: () => void }
  | { kind: "checking"; every: WatchInterval; run: number };

type Known = { login: QueueLogin; seen: SeenQueue };

export function createQueueWatch(deps: WatchDeps): QueueWatch {
  let phase: Phase = { kind: "off" };
  let known: Known | null = null;
  let noGh = false;
  let checks = 0;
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

  const shown = (): string => {
    const now = status();
    return JSON.stringify([now.paused, now.unseen, now.lastCheck === null]);
  };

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
      if (!current(run)) {
        return;
      }
      if (asked.kind === "nobody") {
        noGh = true;
      } else if (asked.answer.ok) {
        noGh = false;
        const recents = await deps.recents();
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
