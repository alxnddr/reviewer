import { create, type StoreApi, type UseBoundStore } from "zustand";
import type {
  GitHubQueue,
  GitHubQueueFailure,
  GitHubQueueResponse,
} from "../../../shared/github-ipc";
import type { Loadable } from "./pull-request-facts";
import type { RefetchFailure } from "./pull-request";

// The reader's review queue as GitHub last answered it (`github:review-queue`): the open pull
// requests they review, asked as their signed-in `gh`. The start screen draws it while gh is
// ready, joined there with the reviews made here (`lib/review-queue.ts`); nothing else reads it.
// Its own store, for the reason the facts and pull request stores give: it belongs to no session.
//
// **The facts store's rules** (`stores/pull-request-facts.ts`), for one answer instead of many:
//
//   - **Asked by the surface that draws it**, never on a timer: when the start screen is entered
//     and the answer is older than `QUEUE_FRESH_MS` (`load`), on its Refresh (`refresh`, which
//     asks past main's minute-long memo), and when the window comes back to the front once the
//     answer is `FOCUS_REFRESH_MS` old (`lib/focus-refresh.ts` decides, `App.tsx` asks).
//   - **One ask at a time.** An ask while one is out for the same login asks nothing more.
//   - **A loaded answer stays on screen** while it is asked again, and through an ask that fails:
//     the rows would otherwise blink out and back on every Refresh, and GitHub's last word is
//     truer than none. The kept answer keeps its `fetchedAt`, so the next ask is still due.
//
// **One login's queue.** The answer is kept with the login it was asked as, and a surface asks
// and draws only for the login gh is signed in as now: the queue of one account must never be
// drawn for another. A new sign-in also drops it outright (`lib/github-recheck.ts`), and an
// answer that lands after the login changed is dropped too. Who is signed in arrives as an
// argument; this store reads no other.
//
// **What a row's action came to** (`outcomes`) is kept here too, by pull request (`refetchKey`):
// the prompt it copied, or why the fetch did not run. Here rather than in the component so it
// outlives the screen (a reader who opens a review and comes back still finds Copy again), and
// dropped with the queue for a new sign-in.

/** How old an answer may be before entering the start screen asks again: one minute, which is
 * main's own memo too, so an earlier ask would be answered from it anyway. Switching between a
 * review tab and a start tab is not asking for news; Refresh always asks. */
export const QUEUE_FRESH_MS = 60_000;

/** The queue as it stands for `login`. */
export type QueueEntry = {
  login: string;
  queue: Loadable<GitHubQueue, GitHubQueueFailure>;
};

/** What a row's Review or Re-review came to: fetched, with the pull request's history being
 * written for its prompt (`preparing`); the prompt, on the clipboard or (when the clipboard
 * refused it) ready to copy, with the sentence to show about its history file, if any
 * (`lib/prompt-history.ts`); or why the fetch did not run. */
export type RowOutcome =
  | { kind: "preparing" }
  | { kind: "prompt"; prompt: string; onClipboard: boolean; historyNotice: string | null }
  | { kind: "failed"; failure: RefetchFailure };

type ReviewQueueState = {
  /** The last queue asked for, and whose it is; null when none was asked or it was dropped. */
  entry: QueueEntry | null;
  /** What each row's last action came to, by `refetchKey`. */
  outcomes: Readonly<Record<string, RowOutcome>>;
  /** Keep what the row for `key` came to, or forget it (null): a new press starts clean. */
  setOutcome: (key: string, outcome: RowOutcome | null) => void;
  /** Ask for `login`'s queue unless an answer for them is under `QUEUE_FRESH_MS` old. */
  load: (login: string) => Promise<void>;
  /** Ask GitHub for `login`'s queue now, past main's memo. */
  refresh: (login: string) => Promise<void>;
  /** Forget the queue: gh is signed in as someone new. */
  forget: () => void;
};

export type ReviewQueueStore = UseBoundStore<StoreApi<ReviewQueueState>>;

/** The queue for `login` in `entry`, or null when it is someone else's or there is none. Logins
 * compare without case, as GitHub's do. */
export function queueFor(
  entry: QueueEntry | null,
  login: string,
): Loadable<GitHubQueue, GitHubQueueFailure> | null {
  return entry !== null && entry.login.toLowerCase() === login.toLowerCase() ? entry.queue : null;
}

/** A store; `now` is the clock `fetchedAt` is read from, injected so a test can pin it. */
export function createReviewQueueStore(now: () => number = Date.now): ReviewQueueStore {
  return create<ReviewQueueState>((set, get) => {
    /** The ask out now: whose queue, and its number. An answer to any other ask is dropped, so
     * one that lands after the login changed or the queue was dropped writes nothing. */
    let asking: { login: string; ticket: number } | null = null;
    let tickets = 0;

    const ask = async (login: string, fresh: boolean): Promise<void> => {
      const bridge = window.reviewer;
      const folded = login.toLowerCase();
      if (!bridge || asking?.login === folded) {
        return;
      }
      const ticket = ++tickets;
      asking = { login: folded, ticket };
      const before = queueFor(get().entry, login);
      if (before?.phase !== "loaded") {
        set({ entry: { login, queue: { phase: "loading" } } });
      }
      let response: GitHubQueueResponse;
      try {
        response = await bridge.getGitHubReviewQueue(fresh ? { fresh } : {});
      } catch (error) {
        // The IPC call itself failed: the same "no answer" as any other, never a queue left
        // loading for the rest of the launch.
        console.error("Asking GitHub for the review queue failed:", error);
        response = { ok: false, failure: { code: "unexpected" } };
      }
      if (asking?.ticket !== ticket) {
        return;
      }
      asking = null;
      if (response.ok) {
        set({
          entry: { login, queue: { phase: "loaded", value: response.value, fetchedAt: now() } },
        });
      } else if (before?.phase !== "loaded") {
        set({ entry: { login, queue: { phase: "failed", failure: response.failure } } });
      }
    };

    return {
      entry: null,
      outcomes: {},
      setOutcome: (key, outcome) =>
        set((state) => {
          const { [key]: _dropped, ...rest } = state.outcomes;
          return { outcomes: outcome === null ? rest : { ...rest, [key]: outcome } };
        }),
      load: async (login) => {
        const queue = queueFor(get().entry, login);
        if (queue?.phase === "loaded" && now() - queue.fetchedAt < QUEUE_FRESH_MS) {
          return;
        }
        await ask(login, false);
      },
      refresh: (login) => ask(login, true),
      forget: () => {
        asking = null;
        set({ entry: null, outcomes: {} });
      },
    };
  });
}

/** The app's one instance; tests build their own. */
export const useReviewQueueStore: ReviewQueueStore = createReviewQueueStore();
