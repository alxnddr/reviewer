import type { PullRequestOperation } from "../../shared/pull-request-ipc";

export type Track = <T>(
  operation: PullRequestOperation,
  task: (signal: AbortSignal) => Promise<T>,
) => Promise<T>;

export type Cancellation = {
  readonly track: Track;
  readonly cancel: (operation: PullRequestOperation) => void;
};

type Running = { readonly operation: PullRequestOperation; readonly controller: AbortController };

export function createCancellation(): Cancellation {
  const running = new Set<Running>();
  return {
    track: async (operation, task) => {
      const entry = { operation, controller: new AbortController() };
      running.add(entry);
      try {
        return await task(entry.controller.signal);
      } finally {
        running.delete(entry);
      }
    },
    cancel: (operation) => {
      for (const entry of running) {
        if (entry.operation === operation) {
          entry.controller.abort();
        }
      }
    },
  };
}
