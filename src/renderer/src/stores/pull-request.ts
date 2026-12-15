import { create } from "zustand";
import { assertNever } from "../../../shared/assert";
import type {
  GitHubFailure,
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
import { promptHistory, type PromptHistory } from "../../../shared/prompt-history";

export type CheckoutState =
  | { kind: "none" }
  | { kind: "found"; checkout: PullRequestCheckout; suggested: BaseSuggestion | null }
  | { kind: "notFound" };

export type PullRequestBusy = "locating" | "picking" | "cloning" | "preparing" | null;

export type DialogPrompt = (
  pr: PullRequest,
  prepared: PreparedPullRequest,
  historyValue: string,
) => string;

export type PreparedState = {
  result: PreparedPullRequest;
  prompt: string;
  historyNotice: string | null;
};

export type PullRequestInfoState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "loaded"; info: GitHubPullRequestInfo }
  | { phase: "failed"; failure: GitHubFailure };

export type RefetchFailure =
  | { code: "flow"; failure: PullRequestFailure }
  | { code: "noCheckout" }
  | { code: "unexpected" };

export type RefetchAnswer =
  | { kind: "fetched"; prepared: PreparedPullRequest }
  | { kind: "failed"; failure: RefetchFailure }
  | { kind: "waits" };

export type RefetchState =
  | { phase: "fetching"; about: string }
  | { phase: "failed"; about: string; failure: RefetchFailure }
  | null;

export function refetchKey(pr: PullRequest): PullRequestKey {
  return pullRequestKey(pr);
}

export function refetchRunsFor(refetch: RefetchState, pr: PullRequest | null): boolean {
  return pr !== null && refetch?.phase === "fetching" && refetch.about === refetchKey(pr);
}

const UNEXPECTED: PullRequestFailure = { code: "git", failure: { code: "unexpected" } };

type Refused = { ok: false; failure: PullRequestFailure };

export async function answered<Answer>(ask: () => Promise<Answer>): Promise<Answer | Refused> {
  try {
    return await ask();
  } catch (error) {
    console.error("A Review Pull Request step failed unexpectedly:", error);
    return { ok: false, failure: UNEXPECTED };
  }
}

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

function newOperation(): PullRequestOperation {
  return crypto.randomUUID();
}

type PullRequestState = {
  open: boolean;
  input: string;
  target: PullRequest | null;
  checkout: CheckoutState;
  base: string;
  baseEdited: boolean;
  info: PullRequestInfoState;
  busy: PullRequestBusy;
  cancelling: boolean;
  failure: PullRequestFailure | null;
  prepared: PreparedState | null;
  refetch: RefetchState;
  fetchNewCommits: (pr: PullRequest, base: PullRequestBase) => Promise<RefetchAnswer>;
  worktrees: { phase: "idle" | "loading" | "loaded"; rows: PullRequestWorktree[] };
  removing: string | null;
  confirmingRemoval: string | null;
  removeFailure: { path: string; failure: PullRequestFailure } | null;
  openDialog: () => void;
  close: () => void;
  toggle: () => void;
  setInput: (input: string) => void;
  setBase: (base: string) => void;
  locate: (pr: PullRequest) => Promise<void>;
  pickCheckout: () => Promise<void>;
  cloneCheckout: () => Promise<void>;
  prepare: (prompt: DialogPrompt) => Promise<PreparedState | null>;
  refreshWorktrees: () => Promise<void>;
  cancel: () => Promise<void>;
  askRemove: (path: string) => void;
  cancelRemove: () => void;
  removeWorktree: (path: string) => Promise<void>;
};

export function initialBase(suggested: BaseSuggestion | null): string {
  return suggested?.name ?? "";
}

export function suggestedBase(
  local: BaseSuggestion | null,
  info: PullRequestInfoState,
): BaseSuggestion | null {
  return info.phase === "loaded" && info.info.base !== null
    ? { name: info.info.base, from: "api" }
    : local;
}

async function guarded<Answer extends GitHubResult<unknown>>(
  ask: () => Promise<Answer>,
): Promise<Answer | { ok: false; failure: { code: "unexpected" } }> {
  try {
    return await ask();
  } catch (error) {
    console.error("A GitHub request failed unexpectedly:", error);
    return { ok: false, failure: { code: "unexpected" } };
  }
}

export function validBase(base: string): PullRequestBase | null {
  const parsed = PullRequestBase.safeParse(base.trim());
  return parsed.success ? parsed.data : null;
}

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
  let dialogOperation: PullRequestOperation | null = null;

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
      void get().refreshWorktrees();
      if (!response.ok) {
        set({ busy: null, cancelling: false, failure: response.failure });
        return null;
      }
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
        const response = await bridge.preparePullRequest({
          pullRequest: pr,
          checkout: { repoPath: checkout.repo.path, remote: checkout.remote },
          base,
          operation: newOperation(),
        });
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
  };
});
