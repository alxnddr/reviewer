import { create, type StoreApi, type UseBoundStore } from "zustand";
import {
  commandTargetKey,
  type AgentCommandStatus,
  type CommandRun,
  type CommandRunRefusal,
  type CommandRunRequest,
  type CommandTarget,
  type ProposeRefusal,
} from "../../../shared/agent-command-ipc";
import { pullRequestKey, type PullRequest } from "../../../shared/pull-request";
import { orFallback } from "./ipc-guard";
import { oneAtATime } from "./one-at-a-time";

export type RunRefusal = CommandRunRefusal | "unexpected";

export type PressCommand =
  | { kind: "none" }
  | { kind: "started" }
  | { kind: "refused"; code: RunRefusal };

export type PressOutcome<Failure> =
  | { kind: "preparing" }
  | {
      kind: "prompt";
      prompt: string;
      onClipboard: boolean;
      historyNotice: string | null;
      command: PressCommand;
    }
  | { kind: "failed"; failure: Failure };

export type RunAnswer = { ok: true; run: CommandRun } | { ok: false; code: RunRefusal };

type ProposeAnswer = { ok: true } | { ok: false; refusal: ProposeRefusal | Unexpected };

export type Unexpected = { code: "unexpected" };

export type CommandBusy = "proposing" | "checking" | "removing" | null;

type AgentCommandState = {
  status: AgentCommandStatus | null;
  draft: string | null;
  refusal: ProposeRefusal | Unexpected | null;
  busy: CommandBusy;
  runs: Readonly<Record<string, CommandRun>>;
  setDraft: (text: string | null) => void;
  load: () => Promise<void>;
  propose: () => Promise<ProposeAnswer>;
  remove: () => Promise<void>;
  check: () => Promise<void>;
  run: (request: CommandRunRequest) => Promise<RunAnswer>;
  stop: (target: CommandTarget) => Promise<void>;
  loadRuns: () => Promise<void>;
};

type AgentCommandStore = UseBoundStore<StoreApi<AgentCommandState>>;

const NO_RUNS: Readonly<Record<string, CommandRun>> = {};

export function runFor(
  runs: Readonly<Record<string, CommandRun>>,
  pr: PullRequest,
): CommandRun | null {
  return runs[pullRequestKey(pr)] ?? null;
}

export function runForTarget(
  runs: Readonly<Record<string, CommandRun>>,
  target: CommandTarget,
): CommandRun | null {
  return runs[commandTargetKey(target)] ?? null;
}

export function runIsOut(run: CommandRun | null): boolean {
  return run?.state.kind === "running" || run?.state.kind === "stopping";
}

function keyed(runs: readonly CommandRun[]): Readonly<Record<string, CommandRun>> {
  return Object.fromEntries(runs.map((run) => [commandTargetKey(run.target), run]));
}

export function createAgentCommandStore(): AgentCommandStore {
  let latestStatus = 0;
  let latestRuns = 0;
  let loading = false;

  return create<AgentCommandState>((set, get) => {
    const askStatus = async <Answer>(
      call: () => Promise<Answer>,
      statusOf: (answer: Answer) => AgentCommandStatus | null,
      failed: string,
    ): Promise<Answer | null> => {
      // Only the latest status ask's answer is kept: a stale check must not overwrite a newer save.
      const asked = ++latestStatus;
      const answer = await orFallback(failed, call, null);
      const status = answer === null ? null : statusOf(answer);
      if (asked === latestStatus && status !== null) {
        set({ status });
      }
      return answer;
    };

    const askRuns = async (): Promise<void> => {
      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      const asked = ++latestRuns;
      const runs = await orFallback(
        "Asking main for the command's runs failed:",
        () => bridge.listAgentCommandRuns(),
        null,
      );
      if (runs !== null && asked === latestRuns) {
        set({ runs: keyed(runs) });
      }
    };

    return {
      status: null,
      draft: null,
      refusal: null,
      busy: null,
      runs: NO_RUNS,

      setDraft: (text) => {
        const status = get().status;
        const saved = status?.command ?? status?.refused?.text ?? "";
        const draft = text === null || text === saved ? null : text;
        if (draft !== get().draft) {
          set({ draft, refusal: null });
        }
      },

      load: async () => {
        const bridge = window.reviewer;
        if (!bridge || loading) {
          return;
        }
        loading = true;
        await askStatus(
          () => bridge.getAgentCommandStatus(),
          (status) => status,
          "Asking main for the command failed:",
        );
        loading = false;
      },

      propose: async () => {
        const bridge = window.reviewer;
        const { draft, busy } = get();
        if (!bridge || draft === null || busy === "proposing" || busy === "removing") {
          return { ok: false, refusal: { code: "unexpected" } };
        }
        set({ busy: "proposing", refusal: null });
        const answer = await askStatus(
          () => bridge.proposeAgentCommand({ text: draft }),
          (response) => (response.ok ? response.status : null),
          "Proposing the command failed:",
        );
        if (answer === null) {
          set({ busy: null, refusal: { code: "unexpected" } });
          return { ok: false, refusal: { code: "unexpected" } };
        }
        if (answer.ok) {
          set({ busy: null, draft: get().draft === draft ? null : get().draft });
          return { ok: true };
        }
        const { ok: _ok, ...refusal } = answer;
        set({ busy: null, refusal: get().draft === draft ? refusal : null });
        return { ok: false, refusal };
      },

      remove: async () => {
        const bridge = window.reviewer;
        if (!bridge || get().busy !== null) {
          return;
        }
        set({ busy: "removing", refusal: null });
        await askStatus(
          () => bridge.removeAgentCommand(),
          (status) => status,
          "Removing the command failed:",
        );
        set({ busy: null, draft: null });
      },

      check: async () => {
        const bridge = window.reviewer;
        if (!bridge || get().busy !== null) {
          return;
        }
        set({ busy: "checking" });
        await askStatus(
          () => bridge.checkAgentCommand(),
          (status) => status,
          "Checking the command's program failed:",
        );
        if (get().busy === "checking") {
          set({ busy: null });
        }
      },

      run: async (request) => {
        const bridge = window.reviewer;
        if (!bridge) {
          return { ok: false, code: "unexpected" };
        }
        const answer: RunAnswer = await orFallback(
          "Running the reader's command failed unexpectedly:",
          () => bridge.runAgentCommand(request),
          { ok: false, code: "unexpected" } as const,
        );
        if (answer.ok) {
          const { run } = answer;
          // Outdates any runs ask in flight.
          latestRuns += 1;
          set({ runs: { ...get().runs, [commandTargetKey(run.target)]: run } });
        }
        return answer;
      },

      stop: async (target) => {
        const bridge = window.reviewer;
        if (!bridge) {
          return;
        }
        await orFallback(
          "Stopping the reader's command failed:",
          () => bridge.stopAgentCommand({ target }),
          undefined,
        );
        await get().loadRuns();
      },

      loadRuns: oneAtATime(askRuns),
    };
  });
}

export const useAgentCommandStore: AgentCommandStore = createAgentCommandStore();
