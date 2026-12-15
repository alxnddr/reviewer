import { create, type StoreApi, type UseBoundStore } from "zustand";
import { pullRequestKey, type PullRequest } from "../../../shared/pull-request";
import type { AutoReviewLimits } from "../../../shared/auto-review";
import type { AutoReviewStatus, QueueWatchStatus } from "../../../shared/queue-watch-ipc";

type QueueWatchState = {
  status: QueueWatchStatus | null;
  auto: AutoReviewStatus | null;
  marked: ReadonlySet<string>;
  revealPending: boolean;
  load: () => Promise<void>;
  confirmAuto: (limits: AutoReviewLimits) => Promise<boolean>;
  seen: () => Promise<void>;
  unmark: (pr: PullRequest) => void;
  endVisit: () => void;
  askReveal: () => void;
  revealDone: () => void;
};

export type QueueWatchStore = UseBoundStore<StoreApi<QueueWatchState>>;

const NO_MARKS: ReadonlySet<string> = new Set();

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
  let latest = 0;

  return create<QueueWatchState>((set, get) => {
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

export const useQueueWatchStore: QueueWatchStore = createQueueWatchStore();
