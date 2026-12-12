import type { PullRequestOperation } from "../../shared/pull-request-ipc";

// What a Cancel can stop, by name. Each fetch or clone the renderer starts carries an operation id
// it chose (`PullRequestOperation`), and a cancel names one, so a Cancel stops exactly the
// operation whose button was pressed: the dialog's Cancel never reaches the overview's Fetch new
// commits, which runs under an id of its own that nothing names. A cancel for an id that is not
// running — it finished, or never started — does nothing. Apart from `handlers.ts` so it runs
// without Electron.

/** Runs a cancellable operation under its id: its signal aborts when, and only when, a cancel
 * names that id while it runs. */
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
  // A set rather than a map by id: the renderer chooses the ids, and two operations under one id
  // are two entries a cancel of that id both stops, never one that overwrites the other's
  // controller and leaves it uncancellable.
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
