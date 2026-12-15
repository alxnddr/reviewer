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

// The reader's command as the window knows it (`main/agent-command/`): the line main keeps, what
// the login shell said of its program, whether this run of the app will run it at all, the draft
// the Settings row is editing, and the latest run of it per pull request. Main keeps the line and
// runs it; this store asks and remembers the answers. Its own store, for the reason the GitHub
// store gives: nothing here belongs to a session.
//
// **The draft is the window's, and only in memory.** The Settings row edits `draft`, not the saved
// line, and nothing is saved until the reader presses Save… and confirms the line in main's own
// dialog (`propose`). Closing Settings keeps the draft, so a reader who closes the sheet to look
// at the queue finds their line where they left it; a relaunch forgets it, which is what an
// unsaved field does. `draft` is null while the field shows the saved line unchanged.
//
// **The store rules the facts and queue stores state** (`stores/pull-request-facts.ts`):
//
//   - **One ask at a time.** `load`, `propose` and `check` each ask nothing while the same ask is
//     out. A Save… pressed while a check is out goes ahead, though: Settings checks the saved
//     line each time it opens, which takes the login shell up to five seconds, and a reader who
//     opened it to change the line pressed Save… (or ⏎) into that check and saw nothing happen.
//     The check's answer is about the line being replaced, so the numbering below drops it, and
//     it leaves `busy` alone once a propose has taken it. Main handles the two at once by the
//     same numbering (`main/agent-command/handlers.ts`). `loadRuns` asked while one is out is not dropped: it asks once more when that one
//     lands, for every ask made meanwhile, because `command:runs-changed` may have announced a
//     change the answer on its way was read before.
//   - **An answer a newer ask replaced is dropped.** Every ask that answers a status takes a
//     number, and only the latest one's answer is kept: a Check again still out when the reader
//     saves a new line would otherwise put the old line's check back on screen. Runs the same
//     way, by their own number.
//   - **No store reads another.** What a surface needs from another store (the queue, the
//     templates, the pull request) arrives as an argument, and this store reads none.
//
// **Runs, by pull request** (`pullRequestKey`, the key every surface already names a pull request
// by): the latest run of each this launch, as main answers `command:runs`. A run started from
// Review Pull Request… shows on the queue's row of the same pull request, because both read it
// here. `run` keeps main's answer at once, so the surface that pressed draws "Running" before the
// event that follows it arrives.

/** Why a press ran nothing: main's refusal, or `unexpected`, an IPC call that rejected instead of
 * answering. Every one is a press that falls back to copying the prompt. */
export type RunRefusal = CommandRunRefusal | "unexpected";

/** What became of the command on one press of Review: none was to run, it started, or main
 * refused it (and the press copied the prompt instead). The run's own state is `runs`', by pull
 * request; this is the press's, which the surface that pressed keeps (`stores/review-queue.ts`'s
 * `RowOutcome` for a queue row). */
export type PressCommand =
  | { kind: "none" }
  | { kind: "started" }
  | { kind: "refused"; code: RunRefusal };

/** What `run` answers: the run main started, or why it started none. */
export type RunAnswer = { ok: true; run: CommandRun } | { ok: false; code: RunRefusal };

/** What `propose` came to: kept (the new status is in the store), or main's refusal. A rejected
 * IPC call is `unexpected`. */
export type ProposeAnswer = { ok: true } | { ok: false; refusal: ProposeRefusal | Unexpected };

type Unexpected = { code: "unexpected" };

/** What the Settings row is waiting on main for, if anything. */
export type CommandBusy = "proposing" | "checking" | "removing" | null;

type AgentCommandState = {
  /** What main keeps, or null until it has answered. */
  status: AgentCommandStatus | null;
  /** The field's text while it differs from the saved line; null while it shows the saved line. */
  draft: string | null;
  /** What the last Save… came to while the draft it saved is still the field's: a refusal or
   * the reader's Cancel, said under the field until the line changes. */
  refusal: ProposeRefusal | Unexpected | null;
  busy: CommandBusy;
  /** The latest run of each pull request this launch, by `pullRequestKey`. */
  runs: Readonly<Record<string, CommandRun>>;
  /** Puts `text` in the field; the saved line itself, or null, clears the draft. */
  setDraft: (text: string | null) => void;
  /** Asks main for the status. */
  load: () => Promise<void>;
  /** Hands the draft to main, which shows its dialog and keeps the line only on the reader's
   * confirm. The draft is cleared when it is kept. */
  propose: () => Promise<ProposeAnswer>;
  /** Forgets the saved line, with no dialog. */
  remove: () => Promise<void>;
  /** Asks the login shell again whether it finds the program. */
  check: () => Promise<void>;
  /** Runs the saved line for one press. */
  run: (request: CommandRunRequest) => Promise<RunAnswer>;
  /** Stops the run for `target` (SIGTERM, then SIGKILL after the grace). */
  stop: (target: CommandTarget) => Promise<void>;
  /** Asks main for every run again, as `command:runs-changed` asks. */
  loadRuns: () => Promise<void>;
};

export type AgentCommandStore = UseBoundStore<StoreApi<AgentCommandState>>;

const NO_RUNS: Readonly<Record<string, CommandRun>> = {};

/** The run of `pr` in `runs`, or null. */
export function runFor(
  runs: Readonly<Record<string, CommandRun>>,
  pr: PullRequest,
): CommandRun | null {
  return runs[pullRequestKey(pr)] ?? null;
}

/** The run for `target` in `runs`, or null. */
export function runForTarget(
  runs: Readonly<Record<string, CommandRun>>,
  target: CommandTarget,
): CommandRun | null {
  return runs[commandTargetKey(target)] ?? null;
}

/** Whether `run` has not ended: a press for its pull request would be refused (`running`). */
export function runIsOut(run: CommandRun | null): boolean {
  return run?.state.kind === "running" || run?.state.kind === "stopping";
}

function keyed(runs: readonly CommandRun[]): Readonly<Record<string, CommandRun>> {
  return Object.fromEntries(runs.map((run) => [commandTargetKey(run.target), run]));
}

export function createAgentCommandStore(): AgentCommandStore {
  /** The number of the latest ask that answers a status, and of the latest runs ask. */
  let latestStatus = 0;
  let latestRuns = 0;
  let loading = false;
  let runsOut: Promise<void> | null = null;
  let runsAgain: Promise<void> | null = null;

  return create<AgentCommandState>((set, get) => {
    /** Asks main with `call` for a status; keeps it when no later status ask was made. Answers
     * the answer, or null when the call rejected. */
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
          // The line is kept; the field shows it, unless the reader typed on meanwhile.
          set({ busy: null, draft: get().draft === draft ? null : get().draft });
          return { ok: true };
        }
        const { ok: _ok, ...refusal } = answer;
        // Said only while the field still holds the line it is about.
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
        // A Save… pressed meanwhile owns `busy` now.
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
          // Kept at once, and the runs ask that may be out is outdated by it.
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
        // Main says `stopping` and then how it ended through `command:runs-changed`; a run that
        // had already ended (`notRunning`) is read again here so the line shows its end.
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

/** The app's one instance; tests build their own. */
export const useAgentCommandStore: AgentCommandStore = createAgentCommandStore();
