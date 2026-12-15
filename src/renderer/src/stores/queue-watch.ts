import { create, type StoreApi, type UseBoundStore } from "zustand";
import { pullRequestKey, type PullRequest } from "../../../shared/pull-request";
import type { AutoReviewLimits } from "../../../shared/auto-review";
import type { AutoReviewStatus, QueueWatchStatus } from "../../../shared/queue-watch-ipc";
import { orFallback } from "./ipc-guard";
import { oneAtATime } from "./one-at-a-time";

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

type QueueWatchStore = UseBoundStore<StoreApi<QueueWatchState>>;

const NO_MARKS: ReadonlySet<string> = new Set();

export function createQueueWatchStore(): QueueWatchStore {
  let latest = 0;

  return create<QueueWatchState>((set, get) => {
    const ask = async (call: () => Promise<QueueWatchStatus>, failed: string): Promise<void> => {
      const asked = ++latest;
      const status = await orFallback(failed, call, null);
      if (status !== null && asked === latest) {
        set({ status });
      }
    };

    const load = oneAtATime(async () => {
      const bridge = window.reviewer;
      if (bridge) {
        await Promise.all([
          ask(() => bridge.getQueueWatchStatus(), "Asking main for the background check failed:"),
          orFallback(
            "Asking main for Review automatically failed:",
            () => bridge.getAutoReviewStatus(),
            null,
          ).then((auto) => {
            if (auto !== null) {
              set({ auto });
            }
          }),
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
        const answer = await orFallback(
          "Asking main to confirm Review automatically failed:",
          () => bridge.confirmAutoReview({ limits }),
          null,
        );
        if (answer === null || !answer.ok) {
          return false;
        }
        const auto = get().auto;
        if (auto === null) {
          void load();
        } else {
          set({ auto: { ...auto, consent: answer.consent } });
        }
        return true;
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
