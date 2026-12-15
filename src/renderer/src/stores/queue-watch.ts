import { create, type StoreApi, type UseBoundStore } from "zustand";
import { pullRequestKey, type PullRequest } from "../../../shared/pull-request";
import type { AutoReviewLimits } from "../../../shared/auto-review";
import type { AutoReviewStatus, QueueWatchStatus } from "../../../shared/queue-watch-ipc";

// Main's background check of the review queue as the window knows it (`main/queue-watch/`): how
// it stands (`queue-watch:status`), and which rows of the start page's queue are marked New for
// this visit. Main asks GitHub on the reader's interval and keeps what it told them; this store
// asks main and remembers the answers. Its own store, for the reason the GitHub store gives:
// nothing here belongs to a session.
//
// **The window still asks GitHub on no timer.** Main's check is the one timed ask, off until the
// reader chooses an interval. The window asks main for the status at launch, each time Settings
// draws the row, and when main sends `queue-watch:changed` (`App.tsx`), which is also when it asks
// the queue again, answered from main's memo, which the check has just filled.
//
// **Seen, and the marks.** While the start page's queue is in front of the reader (the moment is
// `lib/queue-watch-visit.ts`'s), the window says so (`seen`): main clears the Dock's count and
// folds what the window drew into its baseline. Main's answer has nothing unseen left, so the
// window takes the pull requests that were unseen as it asked, and keeps them as `marked`, the
// rows drawn New, until a review comes to the front (`endVisit`, `App.tsx`) or the reader presses
// that row's Review (`unmark`). Kept here rather than in the component because the queue is hidden under a
// search and the start page is drawn again on a tab switch, and a mark must outlive both within
// one visit. A pull request told between the status this store holds and the `seen` that clears
// it is cleared unmarked: it is still in "Needs your review", only without the mark.
//
// **The store rules the other GitHub stores state** (`stores/pull-request-facts.ts`):
//
//   - **One ask at a time.** `load` or `seen` asked while the same ask is out asks once more when
//     it lands, for every ask made meanwhile, because `queue-watch:changed` may announce a change
//     the answer on its way was read before. Dropping it would leave the status stale until the
//     next change; asking every time would put several asks out for one event.
//   - **An answer a newer ask replaced is dropped.** Both asks answer a status and take a number
//     from one counter: a `load` that was out when `seen` cleared what was unseen must not put
//     the unseen pull requests back.
//   - **No store reads another.** Whose queue it is, and whether the start page is in front, are
//     the callers'.
//
// **Reveal.** A click on the notification (`queue-watch:show`) brings the start page forward
// (`App.tsx`) and asks for the first marked row to be scrolled into view (`revealPending`), which
// the queue does once that row is drawn, since the marks arrive with `seen`'s answer, a moment
// after the page is.

type QueueWatchState = {
  /** What main reports, or null until it has answered. */
  status: QueueWatchStatus | null;
  /** What Review automatically has done (`auto-review:status`), asked with every `load`, or null
   * until main has answered. */
  auto: AutoReviewStatus | null;
  /** The rows marked New for this visit to the start page, by `pullRequestKey`. */
  marked: ReadonlySet<string>;
  /** A click on the notification asked for the first marked row to be scrolled into view, and
   * it has not been yet. */
  revealPending: boolean;
  /** Asks main how the check stands. */
  load: () => Promise<void>;
  /** Asks main to let Review automatically run within `limits`, in its own dialog; true once main
   * keeps the reader's confirmation. */
  confirmAuto: (limits: AutoReviewLimits) => Promise<boolean>;
  /** Says the reader is looking at the start page's queue; marks what was unseen. */
  seen: () => Promise<void>;
  /** Takes `pr`'s mark away: the reader pressed its Review. */
  unmark: (pr: PullRequest) => void;
  /** The reader left the start page: every mark goes. */
  endVisit: () => void;
  /** Asks for the first marked row to be scrolled into view. */
  askReveal: () => void;
  /** The row was scrolled into view. */
  revealDone: () => void;
};

export type QueueWatchStore = UseBoundStore<StoreApi<QueueWatchState>>;

const NO_MARKS: ReadonlySet<string> = new Set();

/** One ask at a time: a call while one is out runs `ask` once more when it lands, however many
 * calls were made meanwhile. */
function oneAtATime(ask: () => Promise<void>): () => Promise<void> {
  let out: Promise<void> | null = null;
  let again: Promise<void> | null = null;
  const run = (): Promise<void> => {
    if (out === null) {
      out = ask().finally(() => {
        out = null;
      });
      return out;
    }
    again ??= out.then(() => {
      again = null;
      return run();
    });
    return again;
  };
  return run;
}

export function createQueueWatchStore(): QueueWatchStore {
  /** The number of the latest ask, of either kind. */
  let latest = 0;

  return create<QueueWatchState>((set, get) => {
    /** Asks main with `call` and keeps its status when no later ask was made. */
    const ask = async (call: () => Promise<QueueWatchStatus>, failed: string): Promise<void> => {
      const asked = ++latest;
      try {
        const status = await call();
        if (asked === latest) {
          set({ status });
        }
      } catch (error) {
        console.error(failed, error);
      }
    };

    const load = oneAtATime(async () => {
      const bridge = window.reviewer;
      if (bridge) {
        await Promise.all([
          ask(() => bridge.getQueueWatchStatus(), "Asking main for the background check failed:"),
          bridge.getAutoReviewStatus().then(
            (auto) => set({ auto }),
            (error: unknown) =>
              console.error("Asking main for Review automatically failed:", error),
          ),
        ]);
      }
    });

    const seen = oneAtATime(async () => {
      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      const unseen = get().status?.unseen ?? [];
      if (unseen.length > 0) {
        set({ marked: new Set([...get().marked, ...unseen.map((pr) => pullRequestKey(pr))]) });
      }
      await ask(() => bridge.markQueueWatchSeen(), "Telling main the queue was seen failed:");
    });

    return {
      status: null,
      auto: null,
      marked: NO_MARKS,
      revealPending: false,
      load,
      seen,
      confirmAuto: async (limits) => {
        const bridge = window.reviewer;
        if (!bridge) {
          return false;
        }
        try {
          const answer = await bridge.confirmAutoReview({ limits });
          if (!answer.ok) {
            return false;
          }
          const auto = get().auto;
          if (auto === null) {
            void load();
          } else {
            set({ auto: { ...auto, consent: answer.consent } });
          }
          return true;
        } catch (error) {
          console.error("Asking main to confirm Review automatically failed:", error);
          return false;
        }
      },
      unmark: (pr) => {
        const key = pullRequestKey(pr);
        const { marked } = get();
        if (marked.has(key)) {
          set({ marked: new Set([...marked].filter((other) => other !== key)) });
        }
      },
      endVisit: () => {
        if (get().marked.size > 0 || get().revealPending) {
          set({ marked: NO_MARKS, revealPending: false });
        }
      },
      askReveal: () => set({ revealPending: true }),
      revealDone: () => {
        if (get().revealPending) {
          set({ revealPending: false });
        }
      },
    };
  });
}

/** The app's one instance; tests build their own. */
export const useQueueWatchStore: QueueWatchStore = createQueueWatchStore();
