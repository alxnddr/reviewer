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

// The reader's review queue as GitHub last answered it (`github:review-queue`): the open pull
// requests they review, asked as their signed-in `gh`. The start screen draws it while gh is
// ready, joined there with the reviews made here (`shared/review-queue.ts`); nothing else reads it.
// Its own store, for the reason the facts and pull request stores give: it belongs to no session.
//
// **The facts store's rules** (`stores/pull-request-facts.ts`), for one answer instead of many:
//
//   - **Asked by the surface that draws it**, and the window asks on no timer of its own: when
//     the start screen is entered and the answer is older than `QUEUE_FRESH_MS` (`load`), on its
//     Refresh (`refresh`, which asks past main's minute-long memo), when the window comes back to
//     the front once the answer is `FOCUS_REFRESH_MS` old (`lib/focus-refresh.ts` decides,
//     `App.tsx` asks), and when main's background check says the queue changed
//     (`queue-watch:changed`, `App.tsx`), with the check's time, so an answer older than the
//     check is asked again however young it is. That ask is answered from main's memo, which the
//     check has just filled: main's check (`main/queue-watch/`) is the one timed ask, off until
//     the reader chooses an interval.
//   - **One ask at a time.** An ask while one is out for the same login asks nothing more.
//   - **A loaded answer stays on screen** while it is asked again, and through an ask that fails:
//     the rows would otherwise blink out and back on every Refresh, and GitHub's last word is
//     truer than none. The kept answer keeps its `fetchedAt`, so the next ask is still due.
//
// **One login's queue, by construction.** Everything here is kept in one entry with the login it
// belongs to, and every read names a login (`queueFor`, `outcomesFor`): a surface asks and draws
// only for the login gh is signed in as now, so the queue of one account is never drawn for
// another, nor what a row's action came to. An ask for another login replaces the entry, so the
// old login's rows and outcomes go the moment the new one is asked for; an answer to an ask a
// newer one replaced is dropped. Who is signed in arrives as an argument; this store reads no
// other.
//
// There is deliberately no way to drop the queue or cancel an ask from outside. There was one, a
// `forget()` the sign-in follow-up called (`lib/github-recheck.ts`), and it cleared the ask out
// along with the entry. The start screen asks for the new login the moment the new status lands,
// and whether that ran before or after the follow-up was React's scheduling; when it ran before,
// `forget` cancelled the new login's own ask, its answer was dropped, and the start screen said
// "Asking GitHub…" until Refresh, because it asks again only when the login changes. Keying by
// login already says everything `forget` was for, without a second actor that can race the ask.
// So an ask is ended only by its own answer or by an ask for someone else, and "loading" always
// means an ask is out.
//
// **What a row's action came to** (`outcomes`) is kept in the entry too, by pull request
// (`refetchKey`): the prompt it built and whether it was copied or handed to the reader's command
// (`stores/agent-command.ts` keeps the run itself), or why the fetch did not run. Here rather than
// in the component so it outlives the screen (a reader who opens a review and comes back still
// finds Copy again, or how their command ended). A press names the login it was made as, and its
// outcome is written only while the entry is still that login's: a fetch for one account that
// finishes after gh signed in as another must not draw "Prompt copied" on the new account's row of
// the same pull request.

/** How old an answer may be before entering the start screen asks again: one minute, which is
 * main's own memo too, so an earlier ask would be answered from it anyway. Switching between a
 * review tab and a start tab is not asking for news; Refresh always asks. */
export const QUEUE_FRESH_MS = 60_000;

/** The queue as it stands for `login`, and what its rows' actions came to, by `refetchKey`. */
export type QueueEntry = {
  login: string;
  queue: Loadable<GitHubQueue, GitHubQueueFailure>;
  outcomes: Readonly<Record<string, RowOutcome>>;
};

/** What a row's Review or Re-review came to: fetched, with the pull request's history being
 * written for its prompt (`preparing`); the prompt, with the sentence to show about its history
 * file, if any (`shared/prompt-history.ts`), and what became of the reader's command on the press
 * (`command`): none to run, so the prompt was copied (or, when the clipboard refused it, is ready
 * to copy); started, so nothing was copied; or refused, so the prompt was copied instead. Or why
 * the fetch did not run. */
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
  /** The last queue asked for, and whose it is; null before the first ask. */
  entry: QueueEntry | null;
  /** The last press of Review or Re-review this launch, by `pullRequestKey` for a pull request
   * (from a row or the Summary) and `localBranchKey` for one of the reader's branches: what makes a
   * row read "Your agent is reviewing". */
  presses: Readonly<Record<string, QueuePress>>;
  recordPress: (key: string, press: QueuePress) => void;
  /** Keep what `login`'s row for `key` came to, or forget it (null): a new press starts clean.
   * Nothing is written once the entry is someone else's. */
  setOutcome: (login: string, key: string, outcome: RowOutcome | null) => void;
  /** Ask for `login`'s queue unless an answer for them is under `QUEUE_FRESH_MS` old and, when
   * `since` is given, arrived after it: main's background check had an answer then, and the one
   * held here may not have what it found. */
  load: (login: string, since?: number) => Promise<void>;
  /** Ask GitHub for `login`'s queue now, past main's memo. */
  refresh: (login: string) => Promise<void>;
  /** Archive `item`'s pull request, or bring it back: the row moves at once, and back again if
   * main does not keep it. */
  setArchived: (login: string, item: GitHubQueueItem, archived: boolean) => Promise<void>;
};

export type ReviewQueueStore = UseBoundStore<StoreApi<ReviewQueueState>>;

/** `entry` when it is `login`'s, else null. Logins compare without case, as GitHub's do. */
function entryOf(entry: QueueEntry | null, login: string): QueueEntry | null {
  return entry !== null && entry.login.toLowerCase() === login.toLowerCase() ? entry : null;
}

/** The queue for `login` in `entry`, or null when it is someone else's or there is none. */
export function queueFor(
  entry: QueueEntry | null,
  login: string,
): Loadable<GitHubQueue, GitHubQueueFailure> | null {
  return entryOf(entry, login)?.queue ?? null;
}

const NO_OUTCOMES: Readonly<Record<string, RowOutcome>> = {};

/** What `login`'s rows' actions came to, by `refetchKey`: nothing when the entry is someone
 * else's. */
export function outcomesFor(
  entry: QueueEntry | null,
  login: string,
): Readonly<Record<string, RowOutcome>> {
  return entryOf(entry, login)?.outcomes ?? NO_OUTCOMES;
}

/** A store; `now` is the clock `fetchedAt` is read from, injected so a test can pin it. */
export function createReviewQueueStore(now: () => number = Date.now): ReviewQueueStore {
  return create<ReviewQueueState>((set, get) => {
    /** The ask out now: whose queue, and its number. Set only by `ask` and cleared only by the
     * answer to that ask; an ask for someone else replaces it, and the answer to the replaced one
     * writes nothing. */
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
      // The entry is this login's: it was written so when the ask went out, and only an ask for
      // someone else, which would have taken the ticket, replaces it.
      const outcomes = outcomesFor(get().entry, login);
      if (response.ok) {
        set({
          entry: {
            login,
            queue: { phase: "loaded", value: response.value, fetchedAt: now() },
            outcomes,
          },
        });
      } else if (before?.phase !== "loaded") {
        set({ entry: { login, queue: { phase: "failed", failure: response.failure }, outcomes } });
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

/** The app's one instance; tests build their own. */
export const useReviewQueueStore: ReviewQueueStore = createReviewQueueStore();
