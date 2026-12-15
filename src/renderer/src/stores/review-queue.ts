import { create, type StoreApi, type UseBoundStore } from "zustand";
import type {
  GitHubQueue,
  GitHubQueueFailure,
  GitHubQueueItem,
  GitHubQueueResponse,
} from "../../../shared/github-ipc";
import { samePullRequest } from "../../../shared/pull-request";
import type { QueuePress } from "../../../shared/review-queue";
import type { PressCommand } from "./agent-command";
import type { Loadable } from "./pull-request-facts";
import type { RefetchFailure } from "./pull-request";
import { orFallback } from "./ipc-guard";

export const QUEUE_FRESH_MS = 60_000;

type QueueLoad = Loadable<GitHubQueue, GitHubQueueFailure>;

export type QueueEntry = {
  login: string;
  queue: QueueLoad;
  outcomes: Readonly<Record<string, RowOutcome>>;
};

export type RowOutcome =
  | { kind: "preparing" }
  | {
      kind: "prompt";
      prompt: string;
      onClipboard: boolean;
      historyNotice: string | null;
      command: PressCommand;
    }
  | { kind: "failed"; failure: RefetchFailure };

type ReviewQueueState = {
  entry: QueueEntry | null;
  presses: Readonly<Record<string, QueuePress>>;
  recordPress: (key: string, press: QueuePress) => void;
  setOutcome: (login: string, key: string, outcome: RowOutcome | null) => void;
  load: (login: string, since?: number) => Promise<void>;
  refresh: (login: string) => Promise<void>;
  setArchived: (login: string, item: GitHubQueueItem, archived: boolean) => Promise<void>;
};

type ReviewQueueStore = UseBoundStore<StoreApi<ReviewQueueState>>;

function entryOf(entry: QueueEntry | null, login: string): QueueEntry | null {
  return entry !== null && entry.login.toLowerCase() === login.toLowerCase() ? entry : null;
}

export function queueFor(entry: QueueEntry | null, login: string): QueueLoad | null {
  return entryOf(entry, login)?.queue ?? null;
}

const NO_OUTCOMES: Readonly<Record<string, RowOutcome>> = {};

export function outcomesFor(
  entry: QueueEntry | null,
  login: string,
): Readonly<Record<string, RowOutcome>> {
  return entryOf(entry, login)?.outcomes ?? NO_OUTCOMES;
}

function settledQueue(
  response: GitHubQueueResponse,
  before: QueueLoad | null,
  fetchedAt: number,
): QueueLoad | null {
  if (response.ok) {
    return { phase: "loaded", value: response.value, fetchedAt };
  }
  return before?.phase === "loaded" ? null : { phase: "failed", failure: response.failure };
}

export function createReviewQueueStore(now: () => number = Date.now): ReviewQueueStore {
  return create<ReviewQueueState>((set, get) => {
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
      const kept = entryOf(get().entry, login);
      const before = kept?.queue ?? null;
      if (before?.phase !== "loaded") {
        set({ entry: { login, queue: { phase: "loading" }, outcomes: kept?.outcomes ?? {} } });
      }
      const response = await orFallback(
        "Asking GitHub for the review queue failed:",
        () => bridge.getGitHubReviewQueue(fresh ? { fresh } : {}),
        { ok: false, failure: { code: "unexpected" } } as const,
      );
      if (asking?.ticket !== ticket) {
        return;
      }
      asking = null;
      const queue = settledQueue(response, before, now());
      if (queue !== null) {
        set({ entry: { login, queue, outcomes: outcomesFor(get().entry, login) } });
      }
    };

    return {
      entry: null,
      presses: {},
      recordPress: (key, press) =>
        set((state) => ({ presses: { ...state.presses, [key]: press } })),
      setOutcome: (login, key, outcome) =>
        set((state) => {
          const entry = entryOf(state.entry, login);
          if (entry === null) {
            return state;
          }
          const { [key]: _dropped, ...rest } = entry.outcomes;
          return {
            entry: { ...entry, outcomes: outcome === null ? rest : { ...rest, [key]: outcome } },
          };
        }),
      load: async (login, since) => {
        const queue = queueFor(get().entry, login);
        if (
          queue?.phase === "loaded" &&
          now() - queue.fetchedAt < QUEUE_FRESH_MS &&
          (since === undefined || queue.fetchedAt >= since)
        ) {
          return;
        }
        await ask(login, false);
      },
      refresh: (login) => ask(login, true),
      setArchived: async (login, item, archived) => {
        const bridge = window.reviewer;
        if (!bridge) {
          return;
        }
        const mark = (archivedAt: string | undefined): void =>
          set((state) => {
            const entry = entryOf(state.entry, login);
            if (entry?.queue.phase !== "loaded") {
              return state;
            }
            const items = entry.queue.value.items.map((row) => {
              if (!samePullRequest(row.pullRequest, item.pullRequest)) {
                return row;
              }
              const { archivedAt: _was, ...rest } = row;
              return archivedAt === undefined ? rest : { ...rest, archivedAt };
            });
            const value = { ...entry.queue.value, items };
            return { entry: { ...entry, queue: { ...entry.queue, value } } };
          });
        const was = queueFor(get().entry, login);
        const before =
          was?.phase === "loaded"
            ? was.value.items.find((row) => samePullRequest(row.pullRequest, item.pullRequest))
                ?.archivedAt
            : undefined;
        mark(archived ? new Date(now()).toISOString() : undefined);
        const kept = await bridge
          .setArchived({
            kind: "pullRequest",
            pullRequest: item.pullRequest,
            request: item.request ?? null,
            archived,
          })
          .catch(() => ({ ok: false }) as const);
        if (!kept.ok) {
          mark(before);
        }
      },
    };
  });
}

export const useReviewQueueStore: ReviewQueueStore = createReviewQueueStore();
