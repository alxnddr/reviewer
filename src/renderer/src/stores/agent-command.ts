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

export type RunRefusal = CommandRunRefusal | "unexpected";

export type PressCommand =
  | { kind: "none" }
  | { kind: "started" }
  | { kind: "refused"; code: RunRefusal };

export type RunAnswer = { ok: true; run: CommandRun } | { ok: false; code: RunRefusal };

export type ProposeAnswer = { ok: true } | { ok: false; refusal: ProposeRefusal | Unexpected };

type Unexpected = { code: "unexpected" };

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

export type AgentCommandStore = UseBoundStore<StoreApi<AgentCommandState>>;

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
  let runsOut: Promise<void> | null = null;
  let runsAgain: Promise<void> | null = null;

  return create<AgentCommandState>((set, get) => {
    const askStatus = async <Answer>(
      call: () => Promise<Answer>,
      statusOf: (answer: Answer) => AgentCommandStatus | null,
      failed: string,
    ): Promise<Answer | null> => {
      const asked = ++latestStatus;
      try {
        const answer = await call();
        const status = statusOf(answer);
        if (asked === latestStatus && status !== null) {
          set({ status });
        }
        return answer;
      } catch (error) {
        console.error(failed, error);
        return null;
      }
    };

    const askRuns = async (): Promise<void> => {
      const bridge = window.reviewer;
      if (!bridge) {
        return;
      }
      const asked = ++latestRuns;
      try {
        const runs = await bridge.listAgentCommandRuns();
        if (asked === latestRuns) {
          set({ runs: keyed(runs) });
        }
      } catch (error) {
        console.error("Asking main for the command's runs failed:", error);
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
        let answer: RunAnswer;
        try {
          answer = await bridge.runAgentCommand(request);
        } catch (error) {
          console.error("Running the reader's command failed unexpectedly:", error);
          return { ok: false, code: "unexpected" };
        }
        if (answer.ok) {
          const { run } = answer;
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
        try {
          await bridge.stopAgentCommand({ target });
        } catch (error) {
          console.error("Stopping the reader's command failed:", error);
        }
        await get().loadRuns();
      },

      loadRuns: () => {
        if (runsOut === null) {
          runsOut = askRuns().finally(() => {
            runsOut = null;
          });
          return runsOut;
        }
        runsAgain ??= runsOut.then(() => {
          runsAgain = null;
          return get().loadRuns();
        });
        return runsAgain;
      },
    };
  });
}

export const useAgentCommandStore: AgentCommandStore = createAgentCommandStore();
