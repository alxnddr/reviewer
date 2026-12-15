import { create, type StoreApi, type UseBoundStore } from "zustand";
import {
  localBranchKey,
  type LocalBranch,
  type LocalBranchesResponse,
  type LocalPrepareFailure,
  type ProjectFolders,
} from "../../../shared/local-branches-ipc";
import type { PressCommand } from "./agent-command";
import type { Loadable } from "./pull-request-facts";

export const BRANCHES_FRESH_MS = 60_000;

type Unexpected = { code: "unexpected" };

export type BranchOutcome =
  | { kind: "preparing" }
  | {
      kind: "prompt";
      prompt: string;
      onClipboard: boolean;
      historyNotice: string | null;
      command: PressCommand;
    }
  | { kind: "failed"; failure: LocalPrepareFailure | Unexpected };

type LocalBranchesState = {
  folders: ProjectFolders | null;
  scan: Loadable<LocalBranchesResponse, Unexpected>;
  outcomes: Readonly<Record<string, BranchOutcome>>;
  load: () => Promise<void>;
  refresh: () => Promise<void>;
  chooseFolders: () => Promise<void>;
  removeFolder: (path: string) => Promise<void>;
  setOutcome: (key: string, outcome: BranchOutcome | null) => void;
  setArchived: (branch: LocalBranch, archived: boolean) => Promise<void>;
};

export type LocalBranchesStore = UseBoundStore<StoreApi<LocalBranchesState>>;

export function createLocalBranchesStore(now: () => number = Date.now): LocalBranchesStore {
  return create<LocalBranchesState>((set, get) => {
    let asking: number | null = null;
    let tickets = 0;

    const ask = async (force: boolean): Promise<void> => {
      const bridge = window.reviewer;
      if (!bridge || (asking !== null && !force)) {
        return;
      }
      const ticket = ++tickets;
      asking = ticket;
      const before = get().scan;
      if (before.phase !== "loaded") {
        set({ scan: { phase: "loading" } });
      }
      let answer: LocalBranchesResponse | null;
      try {
        answer = await bridge.listLocalBranches({ force });
      } catch (error) {
        console.error("Asking main for the reader's branches failed:", error);
        answer = null;
      }
      if (asking !== ticket) {
        return;
      }
      asking = null;
      if (answer !== null) {
        set({ scan: { phase: "loaded", value: answer, fetchedAt: now() } });
      } else if (get().scan.phase !== "loaded") {
        set({ scan: { phase: "failed", failure: { code: "unexpected" } } });
      }
    };

    const readFolders = async (): Promise<void> => {
      try {
        const folders = await window.reviewer?.listProjectFolders();
        if (folders !== undefined) {
          set({ folders });
        }
      } catch (error) {
        console.error("Asking main for the projects folders failed:", error);
      }
    };

    return {
      folders: null,
      scan: { phase: "idle" },
      outcomes: {},
      load: async () => {
        const scan = get().scan;
        const fresh = scan.phase === "loaded" && now() - scan.fetchedAt < BRANCHES_FRESH_MS;
        await Promise.all([readFolders(), fresh ? Promise.resolve() : ask(false)]);
      },
      refresh: () => ask(true),
      chooseFolders: async () => {
        const bridge = window.reviewer;
        if (!bridge) {
          return;
        }
        try {
          const answer = await bridge.chooseProjectFolders();
          if (answer.ok) {
            set({ folders: answer.folders });
            await ask(true);
          }
        } catch (error) {
          console.error("Choosing projects folders failed:", error);
        }
      },
      removeFolder: async (path) => {
        const bridge = window.reviewer;
        if (!bridge) {
          return;
        }
        try {
          set({ folders: await bridge.removeProjectFolder({ path }) });
          await ask(true);
        } catch (error) {
          console.error("Removing a projects folder failed:", error);
        }
      },
      setOutcome: (key, outcome) =>
        set((state) => {
          const { [key]: _dropped, ...rest } = state.outcomes;
          return { outcomes: outcome === null ? rest : { ...rest, [key]: outcome } };
        }),
      setArchived: async (branch, archived) => {
        const bridge = window.reviewer;
        if (!bridge) {
          return;
        }
        const key = localBranchKey(branch.repo, branch.name);
        const mark = (archivedAt: string | undefined): void =>
          set((state) => {
            if (state.scan.phase !== "loaded") {
              return state;
            }
            const branches = state.scan.value.branches.map((row) => {
              if (localBranchKey(row.repo, row.name) !== key) {
                return row;
              }
              const { archivedAt: _was, ...rest } = row;
              return archivedAt === undefined ? rest : { ...rest, archivedAt };
            });
            return { scan: { ...state.scan, value: { ...state.scan.value, branches } } };
          });
        mark(archived ? new Date(now()).toISOString() : undefined);
        const kept = await bridge
          .setArchived({
            kind: "branch",
            repo: branch.repo,
            branch: branch.name,
            head: branch.tip,
            archived,
          })
          .catch(() => ({ ok: false }) as const);
        if (!kept.ok) {
          mark(branch.archivedAt);
        }
      },
    };
  });
}

export const useLocalBranchesStore: LocalBranchesStore = createLocalBranchesStore();
