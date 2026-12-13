import { create } from "zustand";
import { assertNever } from "../../../shared/assert";
import type {
  GitHubFailure,
  GitHubInbox,
  GitHubInboxFailure,
  GitHubInboxResponse,
  GitHubPullRequestInfo,
  GitHubResult,
} from "../../../shared/github-ipc";
import {
  pullRequestKey,
  type PullRequest,
  type PullRequestKey,
} from "../../../shared/pull-request";
import {
  PullRequestBase,
  type BaseSuggestion,
  type PreparedPullRequest,
  type PullRequestCheckout,
  type PullRequestFailure,
  type PullRequestLocateResponse,
  type PullRequestOperation,
  type PullRequestWorktree,
} from "../../../shared/pull-request-ipc";
// Relative, not `@/`, like every unit-tested store (`recent-reviews.ts` says why).
import { promptHistory, type PromptHistory } from "../lib/prompt-history";

// Review Pull Request…'s state: the dialog, the pull request it is about, the checkout found for
// it, the worktree made for it, and the list of worktrees made before. Kept out of the review
// store for the reason the recents and onboarding stores are: nothing here belongs to a
// session — this is what happens before the reader's agent has written the review that will
// become one.
//
// The steps are explicit actions rather than one "go" because each is a decision the reader
// may want to see before the next one runs: which checkout the pull request will be fetched
// into (and which remote), and which base it is compared against — the one guess on this
// machine (`BaseSuggestion`). Finding the checkout touches only the disk; the fetch is the
// step that goes to the network, so it is the one behind a button.
//
// What leaves the dialog is the prompt, and it is built here (`expandPrompt`) from the
// template the caller passes — the settings store's — so this store reads no other store and
// its tests need none. The clipboard write is the component's, like every copy in the app
// (`lib/copy-feedback.ts`). Whom the inbox asks about arrives the same way, as an argument, and
// so does which prompt the dialog's fetch ends in (`DialogPrompt`): a first review's, or the
// re-review the start screen's queue offers for the same pull request, which the dialog decides
// from the queue's store and this one never reads.
//
// **Every prompt for a pull request names its history**, written the moment the prompt is built
// (`promptHistoryFor`): the dialog's after its fetch, and, through the same function, the start
// screen queue's and the overview's. Here because this store is already the renderer's one door
// to main's pull request flow, and the queue and the callout reach it without reading each other.
//
// **A fetch with no dialog** (`fetchNewCommits`) runs the same locate and prepare for one pull
// request, from two places: the overview's Fetch new commits, for the pull request a review is
// open on once GitHub says its head moved past the reviewed commit (`lib/pull-request-moved.ts`),
// and the start screen queue's Review and Re-review, which build a prompt from what it answers.
// One implementation, so the two cannot differ in what they fetch or how they refuse. Its state is
// `refetch`, beside the dialog's, never in it. The two keep out of each other's way: a fetch with
// no dialog waits while the dialog runs anything, the dialog starts nothing for the pull request
// being fetched (`refetchRunsFor`), and each fetch or clone carries its own operation id, so the
// dialog's Cancel stops only the dialog's (`main/pull-request/cancellation.ts`).
//
// **GitHub's answers ride beside git's, never in front of them** (`next-features.md`, B3 step 2
// and B5). Looking a pull request up also asks GitHub for its title, state and base (`info`) —
// with the reader's token for its owner when main holds one (Layer C), anonymously otherwise: the answer prefills the base — it is the branch the pull request targets, not a
// guess, so it outranks the checkout's (`suggestedBase`) — and the dialog shows the title and
// state. Without it (a private repository, a spent limit, no network) the flow is B3's exactly:
// the local guess stands and a quiet line says why GitHub did not answer. The inbox (`inbox`) is
// for a reader without a signed-in `gh` who gave a username in Settings (with `gh` the start
// screen's queue is that list), and is fetched on demand only: when the dialog opens, unless the
// same list is under a minute old (`INBOX_FRESH_MS`), and on Refresh, never on a timer: the
// search is unauthenticated (`main/github/handlers.ts` says why) and allows ten requests a minute
// per network. Who to ask about arrives as an argument (`InboxWho`), decided by the dialog from
// what main said about `gh` and the username setting, so this store reads neither store.

/** Where the dialog stands on the checkout for `target`. */
export type CheckoutState =
  | { kind: "none" }
  | { kind: "found"; checkout: PullRequestCheckout; suggested: BaseSuggestion | null }
  | { kind: "notFound" };

/** What the dialog is waiting on, if anything. One at a time: every button that starts one is
 * disabled while another runs. */
export type PullRequestBusy = "locating" | "picking" | "cloning" | "preparing" | null;

/** How the dialog's prompt is written once the worktree is made and the history written
 * (`historyValue`: what `{history}` becomes, `PromptHistory`'s `value`): the dialog decides which
 * prompt (`lib/review-queue.ts`'s `queueActionFor`, from what it reads of the
 * queue and the reviews here), so this store reads no other store. */
export type DialogPrompt = (
  pr: PullRequest,
  prepared: PreparedPullRequest,
  historyValue: string,
) => string;

/** The worktree made, the prompt built for it, and the sentence to show about the prompt's
 * history file, or null when there is nothing to say (`lib/prompt-history.ts`). */
export type PreparedState = {
  result: PreparedPullRequest;
  prompt: string;
  historyNotice: string | null;
};

/** GitHub's account of the pull request in hand: not asked yet, on its way, or its answer. */
export type PullRequestInfoState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "loaded"; info: GitHubPullRequestInfo }
  | { phase: "failed"; failure: GitHubFailure };

/** Whose review requests the inbox lists: the username typed into Settings, asked without a
 * sign-in. A reader whose `gh` is signed in has the start screen's queue instead, and the inbox is
 * not drawn for them (`components/PullRequestDialog.tsx`). */
export type InboxWho = string;

/** The inbox for one `who`. The last list stays on screen (`rows`) while a refresh is in flight
 * and under a failed one, so Refresh never blanks what the reader was looking at. */
export type InboxState =
  | { phase: "idle" }
  | { phase: "loading"; who: InboxWho; rows: GitHubInbox | null }
  | { phase: "loaded"; who: InboxWho; rows: GitHubInbox; fetchedAt: number }
  | { phase: "failed"; who: InboxWho; rows: GitHubInbox | null; failure: GitHubInboxFailure };

/** Why the overview's Fetch new commits did not fetch: the flow's own failure, no checkout main
 * remembers for the pull request — the fetch never shows a picker from the overview, since the
 * worktree being read was made from a checkout main kept, and one it lost is the dialog's to find
 * again — or `unexpected`, an IPC call that rejected instead of answering (main threw past its
 * guard, or its answer did not parse), so the line settles rather than saying "Fetching…" for the
 * rest of the launch and refusing every later fetch. */
export type RefetchFailure =
  | { code: "flow"; failure: PullRequestFailure }
  | { code: "noCheckout" }
  | { code: "unexpected" };

/** What a fetch with no dialog answers: the worktree it made or moved, what stopped it (kept in
 * `refetch` too, for the surface that draws it), or `waits` when it did not start because the
 * dialog or another such fetch is running (`fetchWaitsFor` says which, before the click). */
export type RefetchAnswer =
  | { kind: "fetched"; prepared: PreparedPullRequest }
  | { kind: "failed"; failure: RefetchFailure }
  | { kind: "waits" };

/** A fetch with no dialog, for the pull request it names (`refetchKey`): running, or what stopped
 * it. Null when nothing ran, or the last one fetched. */
export type RefetchState =
  | { phase: "fetching"; about: string }
  | { phase: "failed"; about: string; failure: RefetchFailure }
  | null;

/** A pull request as `RefetchState` names it: its key (`shared/pull-request.ts`), the address
 * folded the way GitHub folds it. */
export function refetchKey(pr: PullRequest): PullRequestKey {
  return pullRequestKey(pr);
}

/** Whether the overview's Fetch new commits is running for `pr`. The dialog starts nothing for
 * that pull request meanwhile: its fetch would queue in main behind the overview's on the same
 * worktree, and its Look up would redraw the dialog around a checkout being fetched into. */
export function refetchRunsFor(refetch: RefetchState, pr: PullRequest | null): boolean {
  return pr !== null && refetch?.phase === "fetching" && refetch.about === refetchKey(pr);
}

/** What stands for a dialog step whose IPC call rejected instead of answering (main threw past
 * its guard, or its answer did not parse): main's own answer for an unexpected throw
 * (`settled` in `main/pull-request/handlers.ts`), so the dialog settles on a failure line instead
 * of a spinner that stays for the rest of the launch and disables every button. */
const UNEXPECTED: PullRequestFailure = { code: "git", failure: { code: "unexpected" } };

type Refused = { ok: false; failure: PullRequestFailure };

async function answered<Answer>(ask: () => Promise<Answer>): Promise<Answer | Refused> {
  try {
    return await ask();
  } catch (error) {
    console.error("A Review Pull Request step failed unexpectedly:", error);
    return { ok: false, failure: UNEXPECTED };
  }
}

/** Writes `pr`'s history file for a prompt about to be built, and answers what `{history}` is and
 * what to say about it. Asked at the moment the prompt is built and never earlier: the file holds
 * the reviews made here and GitHub's conversation as they are now. An IPC call that rejects
 * (main threw past its guard, or its answer did not parse) is main's `unexpected`, so the prompt
 * is still built and the review is not held up by a file that only helps it. */
export async function promptHistoryFor(pr: PullRequest): Promise<PromptHistory> {
  const bridge = window.reviewer;
  if (!bridge) {
    return promptHistory({ ok: false, failure: { code: "unexpected" } });
  }
  try {
    return promptHistory(await bridge.writePullRequestHistory({ pullRequest: pr }));
  } catch (error) {
    console.error("Writing the pull request's history failed unexpectedly:", error);
    return promptHistory({ ok: false, failure: { code: "unexpected" } });
  }
}

/** A name for one fetch or clone, which a Cancel of it carries (`PullRequestOperation`). */
function newOperation(): PullRequestOperation {
  return crypto.randomUUID();
}

/** How long a fetched inbox counts as fresh enough that reopening the dialog does not ask again.
 * A reader toggling the dialog is not asking for news; Refresh always asks. */
export const INBOX_FRESH_MS = 60_000;

type PullRequestState = {
  open: boolean;
  /** The field's text, as typed or pasted. Read by `readPullRequestInput` on every render. */
  input: string;
  /** The pull request the panels below the field are about: the one last looked up. */
  target: PullRequest | null;
  checkout: CheckoutState;
  /** The base the fetch will use — prefilled from the suggestion, the reader's to correct. */
  base: string;
  /** Whether the reader has typed in the base field since the checkout was found: a GitHub answer
   * arriving after that never overwrites what they typed. */
  baseEdited: boolean;
  /** GitHub's title, state and base for `target`. */
  info: PullRequestInfoState;
  inbox: InboxState;
  busy: PullRequestBusy;
  /** Cancel was pressed and the operation has not answered yet. It answers at once from a
   * fetch or clone; a checkout already under way is never stopped halfway (a truncated tree is
   * worse than a late one — `addDetachedWorktree` in main), so the dialog says it is finishing. */
  cancelling: boolean;
  failure: PullRequestFailure | null;
  prepared: PreparedState | null;
  /** The fetch with no dialog (`fetchNewCommits`). Apart from `busy`, which is the dialog's: this
   * fetch is about a pull request the overview or the start screen names, not the one the dialog
   * holds, and must not be drawn there as the dialog's own. */
  refetch: RefetchState;
  /** Fetch a pull request into the worktree the flow keeps for it, with no dialog: the overview's
   * Fetch new commits, and the start screen queue's Review and Re-review. The same two steps as
   * the dialog's, locate then prepare, under all of the flow's rules: the worktree moves to the
   * new head only if it holds no work. Answers the worktree, or why not. Never while the dialog
   * runs an operation of its own, and one at a time: each surface disables its button with the
   * reason while another runs (`lib/pull-request-moved.ts`'s `fetchWaitsFor`) rather than queueing
   * a second, because a queued fetch would run on a worktree the reader may have changed in the
   * meantime, unasked. */
  fetchNewCommits: (pr: PullRequest, base: PullRequestBase) => Promise<RefetchAnswer>;
  worktrees: { phase: "idle" | "loading" | "loaded"; rows: PullRequestWorktree[] };
  /** The worktree a Remove is running on, so its row alone shows it. */
  removing: string | null;
  /** The worktree whose Remove is asking to be confirmed, or null. Removing deletes a directory
   * — ignored files and all — so the first press asks and the second does it. */
  confirmingRemoval: string | null;
  /** The last refused removal and why, shown on that row. */
  removeFailure: { path: string; failure: PullRequestFailure } | null;
  openDialog: () => void;
  close: () => void;
  toggle: () => void;
  setInput: (input: string) => void;
  setBase: (base: string) => void;
  /** Step 1: a checkout among the ones the app knows. */
  locate: (pr: PullRequest) => Promise<void>;
  /** Locate Repository…: the reader names the checkout. */
  pickCheckout: () => Promise<void>;
  /** The no-checkout fallback: a partial clone into a folder the reader picks. */
  cloneCheckout: () => Promise<void>;
  /** Steps 2–4: fetch, worktree, and the prompt with its history written — answered so the caller
   * can copy it. */
  prepare: (prompt: DialogPrompt) => Promise<PreparedState | null>;
  refreshWorktrees: () => Promise<void>;
  /** Stops the dialog's own fetch or clone in flight, by the name it was started under; it
   * answers `cancelled`. The overview's Fetch new commits runs on. */
  cancel: () => Promise<void>;
  askRemove: (path: string) => void;
  cancelRemove: () => void;
  removeWorktree: (path: string) => Promise<void>;
  /** The open pull requests requesting `who`'s review. Skipped while one is in flight for the
   * same `who`, and — unless `force` — while the last one is fresh (`INBOX_FRESH_MS`). */
  refreshInbox: (who: InboxWho, options?: { force?: boolean }) => Promise<void>;
};

/** The base the field starts from once a checkout is found. The one place a suggestion becomes
 * the field's text; which suggestion that is, is `suggestedBase`'s. */
export function initialBase(suggested: BaseSuggestion | null): string {
  return suggested?.name ?? "";
}

/** The suggestion that stands: GitHub's `base.ref` when it answered with one — the branch the
 * pull request targets, which outranks anything this machine can guess — else the checkout's
 * own (`remoteHead` / `localDefault`). */
export function suggestedBase(
  local: BaseSuggestion | null,
  info: PullRequestInfoState,
): BaseSuggestion | null {
  return info.phase === "loaded" && info.info.base !== null
    ? { name: info.info.base, from: "api" }
    : local;
}

/** A GitHub channel's answer, or — when the IPC call itself rejects (main threw past its guard,
 * or its answer did not parse) — the typed failure that stands for it, so the inbox and the pull
 * request's summary settle instead of staying "loading" for the rest of the session. */
async function guarded<Answer extends GitHubResult<unknown> | GitHubInboxResponse>(
  ask: () => Promise<Answer>,
): Promise<Answer | { ok: false; failure: { code: "unexpected" } }> {
  try {
    return await ask();
  } catch (error) {
    console.error("A GitHub request failed unexpectedly:", error);
    return { ok: false, failure: { code: "unexpected" } };
  }
}

/** The last list an inbox state holds for `who`, if any — what stays on screen while it is
 * asked again. A list for someone else is not this one's. */
function rowsFor(inbox: InboxState, who: InboxWho): GitHubInbox | null {
  return inbox.phase === "idle" || inbox.who !== who ? null : inbox.rows;
}

/** The base as a branch name, or null while the field holds something git would refuse — by
 * git's own rules (`PullRequestBase`, the schema the prepare request is parsed with), so `a/.b`
 * is a field error here and never a refusal from the far end of a fetch. */
export function validBase(base: string): PullRequestBase | null {
  const parsed = PullRequestBase.safeParse(base.trim());
  return parsed.success ? parsed.data : null;
}

/** Everything about the pull request in hand, back to "nothing asked yet". */
const NO_TARGET = {
  target: null,
  checkout: { kind: "none" },
  base: "",
  baseEdited: false,
  info: { phase: "idle" },
  failure: null,
  prepared: null,
} as const satisfies Partial<PullRequestState>;

export const usePullRequestStore = create<PullRequestState>((set, get) => {
  /** The dialog's fetch or clone in flight, by the name its Cancel carries. Not state: nothing
   * draws it, and `busy` already says what is running. */
  let dialogOperation: PullRequestOperation | null = null;

  /** A locate-shaped answer landed for `pr`: a checkout to show, the dialog's "none known", a
   * dismissed picker (which changes nothing), or a failure. Ignored when the reader has moved
   * on to another pull request while it was in flight. */
  const settleLocate = (pr: PullRequest, response: PullRequestLocateResponse): void => {
    if (get().target !== pr) {
      return;
    }
    if (!response.ok) {
      set({ busy: null, cancelling: false, failure: response.failure });
      return;
    }
    const outcome = response.value;
    switch (outcome.kind) {
      case "found":
        set({
          busy: null,
          cancelling: false,
          failure: null,
          prepared: null,
          checkout: { kind: "found", checkout: outcome.checkout, suggested: outcome.base },
          base: initialBase(suggestedBase(outcome.base, get().info)),
          baseEdited: false,
        });
        return;
      case "notFound":
        set({ busy: null, cancelling: false, checkout: { kind: "notFound" } });
        return;
      case "canceled":
        set({ busy: null, cancelling: false });
        return;
      default:
        assertNever(outcome);
    }
  };

  /** GitHub's answer about `pr`, beside the checkout lookup and independent of it: whichever
   * lands second finds the other in place, and the base follows `suggestedBase` either way —
   * unless the reader has already typed one. */
  const loadInfo = async (pr: PullRequest): Promise<void> => {
    const bridge = window.reviewer;
    if (!bridge) {
      return;
    }
    const response = await guarded(() => bridge.getGitHubPullRequest({ pullRequest: pr }));
    if (get().target !== pr) {
      return;
    }
    const info: PullRequestInfoState = response.ok
      ? { phase: "loaded", info: response.value }
      : { phase: "failed", failure: response.failure };
    const { checkout, baseEdited } = get();
    set({
      info,
      ...(checkout.kind === "found" && !baseEdited
        ? { base: initialBase(suggestedBase(checkout.suggested, info)) }
        : {}),
    });
  };

  return {
    open: false,
    input: "",
    ...NO_TARGET,
    inbox: { phase: "idle" },
    busy: null,
    cancelling: false,
    worktrees: { phase: "idle", rows: [] },
    refetch: null,
    removing: null,
    confirmingRemoval: null,
    removeFailure: null,

    openDialog: () => {
      set({ open: true, removeFailure: null, confirmingRemoval: null });
      void get().refreshWorktrees();
    },
    // The pull request in hand survives a close: a reader who closes the dialog to paste the
    // prompt and comes back finds the worktree and the prompt where they left them. So does an
    // operation in flight — closing is not cancelling (`handlers.ts` in main says why): it runs
    // on, `busy` stays set, and the reopened dialog shows it running with its Cancel.
    close: () => set({ open: false, confirmingRemoval: null }),
    toggle: () => {
      if (get().open) {
        get().close();
      } else {
        get().openDialog();
      }
    },

    setInput: (input) => set({ input }),
    setBase: (base) => set({ base, baseEdited: true, failure: null }),

    locate: async (pr) => {
      const bridge = window.reviewer;
      if (!bridge || get().busy !== null || refetchRunsFor(get().refetch, pr)) {
        return;
      }
      set({ ...NO_TARGET, target: pr, busy: "locating", info: { phase: "loading" } });
      void loadInfo(pr);
      settleLocate(pr, await answered(() => bridge.locatePullRequestCheckout({ pullRequest: pr })));
    },

    pickCheckout: async () => {
      const bridge = window.reviewer;
      const { target, busy } = get();
      if (!bridge || target === null || busy !== null) {
        return;
      }
      set({ busy: "picking", failure: null });
      settleLocate(
        target,
        await answered(() => bridge.pickPullRequestCheckout({ pullRequest: target })),
      );
    },

    cloneCheckout: async () => {
      const bridge = window.reviewer;
      const { target, busy, refetch } = get();
      if (!bridge || target === null || busy !== null || refetchRunsFor(refetch, target)) {
        return;
      }
      const operation = newOperation();
      dialogOperation = operation;
      set({ busy: "cloning", failure: null });
      const response = await answered(() =>
        bridge.clonePullRequestRepo({ pullRequest: target, operation }),
      );
      if (dialogOperation === operation) {
        dialogOperation = null;
      }
      settleLocate(target, response);
    },

    prepare: async (prompt) => {
      const bridge = window.reviewer;
      const { target, checkout, busy, refetch } = get();
      const base = validBase(get().base);
      if (
        !bridge ||
        target === null ||
        checkout.kind !== "found" ||
        base === null ||
        busy !== null ||
        refetchRunsFor(refetch, target)
      ) {
        return null;
      }
      const operation = newOperation();
      dialogOperation = operation;
      set({ busy: "preparing", failure: null, prepared: null });
      const response = await answered(() =>
        bridge.preparePullRequest({
          pullRequest: target,
          checkout: { repoPath: checkout.checkout.repo.path, remote: checkout.checkout.remote },
          base,
          operation,
        }),
      );
      if (dialogOperation === operation) {
        dialogOperation = null;
      }
      if (get().target !== target) {
        return null;
      }
      // The list changes whatever happened: a created worktree is a new row, and a failure
      // after the fetch (a dirty worktree left alone) still moved what its row shows.
      void get().refreshWorktrees();
      if (!response.ok) {
        set({ busy: null, cancelling: false, failure: response.failure });
        return null;
      }
      // Still "preparing" while the history is written: the prompt is the step's result, and a
      // button enabled before it exists would start a second fetch under the first's prompt.
      const history = await promptHistoryFor(target);
      if (get().target !== target) {
        set({ busy: null, cancelling: false });
        return null;
      }
      const prepared = {
        result: response.value,
        prompt: prompt(target, response.value, history.value),
        historyNotice: history.notice,
      };
      set({ busy: null, cancelling: false, prepared });
      return prepared;
    },

    fetchNewCommits: async (pr, base) => {
      const bridge = window.reviewer;
      if (!bridge || get().busy !== null || get().refetch?.phase === "fetching") {
        return { kind: "waits" };
      }
      const about = refetchKey(pr);
      const fail = (failure: RefetchFailure): RefetchAnswer => {
        set({ refetch: { phase: "failed", about, failure } });
        return { kind: "failed", failure };
      };
      set({ refetch: { phase: "fetching", about } });
      try {
        const located = await bridge.locatePullRequestCheckout({ pullRequest: pr });
        if (!located.ok) {
          return fail({ code: "flow", failure: located.failure });
        }
        if (located.value.kind !== "found") {
          return fail({ code: "noCheckout" });
        }
        const { checkout } = located.value;
        // Its own name, which no Cancel carries: neither surface offers one, and the dialog's
        // names only the dialog's operation.
        const response = await bridge.preparePullRequest({
          pullRequest: pr,
          checkout: { repoPath: checkout.repo.path, remote: checkout.remote },
          base,
          operation: newOperation(),
        });
        // The list is what says the worktree now stands on the new head, and a failure after the
        // fetch (a worktree holding work, left alone) still moved what its row shows.
        await get().refreshWorktrees();
        if (!response.ok) {
          return fail({ code: "flow", failure: response.failure });
        }
        set({ refetch: null });
        return { kind: "fetched", prepared: response.value };
      } catch (error) {
        console.error("Fetching the pull request's new commits failed unexpectedly:", error);
        return fail({ code: "unexpected" });
      }
    },

    refreshWorktrees: async () => {
      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      set((state) => ({ worktrees: { phase: "loading", rows: state.worktrees.rows } }));
      const response = await bridge.listPullRequestWorktrees();
      set({ worktrees: { phase: "loaded", rows: response.worktrees } });
    },

    cancel: async () => {
      const bridge = window.reviewer;
      const { busy } = get();
      const operation = dialogOperation;
      // Only what a Cancel can stop: a picker is the OS's to dismiss, and a locate is quick.
      if (!bridge || operation === null || (busy !== "preparing" && busy !== "cloning")) {
        return;
      }
      set({ cancelling: true });
      await bridge.cancelPullRequest({ operation });
    },

    askRemove: (path) => set({ confirmingRemoval: path, removeFailure: null }),
    cancelRemove: () => set({ confirmingRemoval: null }),

    removeWorktree: async (path) => {
      const bridge = window.reviewer;
      if (!bridge || get().removing !== null || get().confirmingRemoval !== path) {
        return;
      }
      set({ removing: path, removeFailure: null, confirmingRemoval: null });
      const response = await bridge.removePullRequestWorktree({ path });
      set({
        removing: null,
        removeFailure: response.ok ? null : { path, failure: response.failure },
      });
      await get().refreshWorktrees();
    },

    refreshInbox: async (who, options) => {
      const bridge = window.reviewer;
      const { inbox } = get();
      if (!bridge || (inbox.phase === "loading" && inbox.who === who)) {
        return;
      }
      if (
        options?.force !== true &&
        inbox.phase === "loaded" &&
        inbox.who === who &&
        Date.now() - inbox.fetchedAt < INBOX_FRESH_MS
      ) {
        return;
      }
      const rows = rowsFor(inbox, who);
      set({ inbox: { phase: "loading", who, rows } });
      const response = await guarded(() => bridge.listReviewRequests({ login: who }));
      // The username or the connection changed while this was out: the newer ask owns the slot.
      const now = get().inbox;
      if (now.phase !== "loading" || now.who !== who) {
        return;
      }
      set({
        inbox: response.ok
          ? { phase: "loaded", who, rows: response.value, fetchedAt: Date.now() }
          : { phase: "failed", who, rows, failure: response.failure },
      });
    },
  };
});
