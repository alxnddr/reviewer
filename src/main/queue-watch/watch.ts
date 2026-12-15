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

type WatchInterval = Exclude<QueueWatchEvery, "off">;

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

type SleepCause = "suspend" | "lock";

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

type WatchState = {
  phase: Phase;
  known: Known | null;
  noGh: boolean;
  checks: number;
  lastEnded: number;
  holding: Set<SleepCause>;
};

type Watcher = { deps: WatchDeps; state: WatchState };

type Asked = Awaited<ReturnType<QueueReads["ask"]>>;

function paused({ deps, state }: Watcher): QueueWatchPaused | null {
  if (state.phase.kind === "off") {
    return null;
  }
  if (deps.exposed()) {
    return "exposed";
  }
  return state.noGh ? "noGh" : null;
}

function statusOf(watcher: Watcher): QueueWatchStatus {
  const { phase, known } = watcher.state;
  return {
    every: phase.kind === "off" ? "off" : phase.every,
    paused: paused(watcher),
    delivery: watcher.deps.teller.delivery(),
    developerSigned: DEVELOPER_SIGNED,
    lastCheck: known === null ? null : new Date(known.seen.at).toISOString(),
    unseen: known === null ? [] : [...known.seen.unseen.values()].map((told) => told.pullRequest),
  };
}

function shown(watcher: Watcher): string {
  const now = statusOf(watcher);
  return JSON.stringify([now.paused, now.unseen, now.lastCheck === null]);
}

function held({ deps, state }: Watcher): boolean {
  return state.holding.size > 0 || deps.exposed();
}

function arm(watcher: Watcher, every: WatchInterval, ms: number, fresh: boolean): void {
  const { deps, state } = watcher;
  if (state.phase.kind === "waiting") {
    state.phase.cancel();
  }
  if (held(watcher)) {
    state.phase = { kind: "idle", every };
    return;
  }
  const cancel = deps.schedule(() => {
    if (state.phase.kind === "waiting") {
      void check(watcher, state.phase.every, state.phase.fresh);
    }
  }, ms);
  state.phase = { kind: "waiting", every, due: deps.now() + ms, fresh, cancel };
}

function current({ state }: Watcher, run: number): boolean {
  return state.phase.kind === "checking" && state.phase.run === run;
}

async function takeAnswer(watcher: Watcher, run: number, asked: Asked): Promise<boolean> {
  const { deps, state } = watcher;
  if (asked.kind === "nobody") {
    state.noGh = true;
    return false;
  }
  if (!asked.answer.ok) {
    return false;
  }
  state.noGh = false;
  const recents = await deps.recents();
  if (recents === null || !current(watcher, run)) {
    return false;
  }
  const queue = asked.answer.value;
  const step = watchStep(
    state.known?.seen ?? null,
    asked.login,
    { queue, at: deps.now() },
    recents,
  );
  state.known = { login: asked.login, seen: step.next };
  deps.teller.tell(step.told, step.next.unseen.size);
  deps.consider(step.told, queue, recents);
  return step.told.length > 0;
}

async function check(watcher: Watcher, every: WatchInterval, fresh: boolean): Promise<void> {
  const { deps, state } = watcher;
  state.checks += 1;
  const run = state.checks;
  state.phase = { kind: "checking", every, run };
  const before = shown(watcher);
  let toldAny = false;
  try {
    const asked = await deps.queue.ask(fresh);
    if (!current(watcher, run)) {
      return;
    }
    toldAny = await takeAnswer(watcher, run, asked);
  } catch (error) {
    console.error("The background check of the review queue failed:", error);
  }
  if (!current(watcher, run) || state.phase.kind !== "checking") {
    return;
  }
  state.lastEnded = deps.now();
  arm(watcher, state.phase.every, intervalMs(state.phase.every), false);
  if (toldAny || shown(watcher) !== before) {
    deps.changed();
  }
}

function turnOn(watcher: Watcher, every: WatchInterval, byReader: boolean): void {
  if (byReader && !watcher.deps.exposed()) {
    watcher.deps.teller.announce();
  }
  if (held(watcher)) {
    watcher.state.phase = { kind: "idle", every };
    return;
  }
  void check(watcher, every, false);
}

function turnOff({ deps, state }: Watcher): void {
  if (state.phase.kind === "off") {
    return;
  }
  if (state.phase.kind === "waiting") {
    state.phase.cancel();
  }
  state.phase = { kind: "off" };
  state.known = null;
  state.noGh = false;
  deps.teller.clear();
  deps.changed();
}

function configure(watcher: Watcher, next: QueueWatchEvery, byReader: boolean): void {
  const { deps, state } = watcher;
  if (next === "off") {
    turnOff(watcher);
    return;
  }
  const { phase } = state;
  switch (phase.kind) {
    case "off":
      turnOn(watcher, next, byReader);
      if (byReader) {
        deps.changed();
      }
      return;
    case "idle":
    case "checking":
      state.phase = { ...phase, every: next };
      return;
    case "waiting":
      if (phase.fresh) {
        state.phase = { ...phase, every: next };
      } else if (phase.every !== next) {
        arm(watcher, next, Math.max(0, state.lastEnded + intervalMs(next) - deps.now()), false);
      }
      break;
  }
}

async function markSeen(watcher: Watcher): Promise<QueueWatchStatus> {
  const { deps, state } = watcher;
  deps.teller.clear();
  const before = state.known;
  if (before !== null) {
    const recents = await deps.recents();
    const { known } = state;
    if (known !== null && known.login === before.login) {
      const answer = recents === null ? null : deps.queue.peek(before.login);
      state.known = { ...known, seen: seenByReader(known.seen, answer, recents ?? []) };
    }
  }
  return statusOf(watcher);
}

export function createQueueWatch(deps: WatchDeps): QueueWatch {
  const state: WatchState = {
    phase: { kind: "off" },
    known: null,
    noGh: false,
    checks: 0,
    lastEnded: 0,
    holding: new Set(),
  };
  const watcher: Watcher = { deps, state };
  return {
    start: (every) => configure(watcher, every, false),
    configure: (every) => configure(watcher, every, true),
    asleep: (cause) => {
      state.holding.add(cause);
      if (state.phase.kind === "waiting") {
        state.phase.cancel();
        state.phase = { kind: "idle", every: state.phase.every };
      }
    },
    awake: (cause) => {
      if (!state.holding.delete(cause) || state.holding.size > 0) {
        return;
      }
      if (state.phase.kind === "idle" || state.phase.kind === "waiting") {
        arm(watcher, state.phase.every, WAKE_DELAY_MS, true);
      }
    },
    seen: () => markSeen(watcher),
    status: () => statusOf(watcher),
  };
}
