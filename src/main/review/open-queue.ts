import type { Session } from "../../shared/session";
import type { ReviewOpenRequest } from "./guard";
import type { ReviewArrival } from "./handlers";

export type ReviewOpenQueueDeps = {
  importSession: (request: ReviewOpenRequest) => Promise<ReviewArrival | null>;
  hasWindow: () => boolean;
  createWindow: () => void;
  focusWindow: () => void;
  whenWindowReady: () => Promise<void>;
  notifySessionsChanged: () => void;
  announce: (session: Session) => void;
};

export type ReviewOpenQueue = {
  enqueue: (request: ReviewOpenRequest) => void;
  markReady: () => void;
};

export function createReviewOpenQueue(deps: ReviewOpenQueueDeps): ReviewOpenQueue {
  const pending: ReviewOpenRequest[] = [];
  let ready = false;
  let draining = false;

  async function reveal(request: ReviewOpenRequest): Promise<void> {
    const arrival = await deps.importSession(request);
    if (!deps.hasWindow()) {
      deps.createWindow();
      if (arrival?.behind === true) {
        deps.announce(arrival.opened);
      }
      return;
    }
    if (arrival?.behind !== true) {
      deps.focusWindow();
    }
    if (arrival !== null) {
      await deps.whenWindowReady();
      deps.notifySessionsChanged();
      if (arrival.behind) {
        deps.announce(arrival.opened);
      }
    }
  }

  async function drain(): Promise<void> {
    if (draining) {
      return;
    }
    draining = true;
    try {
      let next = pending.shift();
      while (next !== undefined) {
        await reveal(next);
        next = pending.shift();
      }
    } finally {
      draining = false;
    }
  }

  return {
    enqueue: (request) => {
      pending.push(request);
      if (ready) {
        void drain();
      }
    },
    markReady: () => {
      ready = true;
      void drain();
    },
  };
}
