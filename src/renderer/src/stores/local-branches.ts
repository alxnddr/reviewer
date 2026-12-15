import { create, type StoreApi, type UseBoundStore } from "zustand";
import {
  localBranchKey,
  type LocalBranch,
  type LocalBranchesResponse,
  type LocalPrepareFailure,
  type ProjectFolders,
} from "../../../shared/local-branches-ipc";
import type { PressOutcome, Unexpected } from "./agent-command";
import { MAIN_MEMO_MS } from "./review-queue";
import type { Loadable } from "./pull-request-facts";
import { orFallback } from "./ipc-guard";
import { archiveOptimistically, withArchivedAt } from "./optimistic-archive";

export type BranchOutcome = PressOutcome<LocalPrepareFailure | Unexpected>;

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

type LocalBranchesStore = UseBoundStore<StoreApi<LocalBranchesState>>;

function createLocalBranchesStore(now: () => number = Date.now): LocalBranchesStore {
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
      const answer = await orFallback(
        "Asking main for the reader's branches failed:",
        () => bridge.listLocalBranches({ force }),
        null,
      );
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
      const folders = await orFallback(
        "Asking main for the projects folders failed:",
        () => Promise.resolve(window.reviewer?.listProjectFolders()),
        undefined,
      );
      if (folders !== undefined) {
        set({ folders });
      }
    };

    return {
      folders: null,
      scan: { phase: "idle" },
      outcomes: {},
      load: async () => {
        const scan = get().scan;
        const fresh = scan.phase === "loaded" && now() - scan.fetchedAt < MAIN_MEMO_MS;
        await Promise.all([readFolders(), fresh ? Promise.resolve() : ask(false)]);
      },
      refresh: () => ask(true),
      chooseFolders: async () => {
        const bridge = window.reviewer;
        if (!bridge) {
          return;
        }
        const answer = await orFallback(
          "Choosing projects folders failed:",
          () => bridge.chooseProjectFolders(),
          null,
        );
        if (answer?.ok === true) {
          set({ folders: answer.folders });
          await ask(true);
        }
      },
      removeFolder: async (path) => {
        const bridge = window.reviewer;
        if (!bridge) {
          return;
        }
        const folders = await orFallback(
          "Removing a projects folder failed:",
          () => bridge.removeProjectFolder({ path }),
          null,
        );
        if (folders !== null) {
          set({ folders });
          await ask(true);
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
            const branches = state.scan.value.branches.map((row) =>
              localBranchKey(row.repo, row.name) === key ? withArchivedAt(row, archivedAt) : row,
            );
            return { scan: { ...state.scan, value: { ...state.scan.value, branches } } };
          });
        await archiveOptimistically({
          mark,
          archivedAt: archived ? new Date(now()).toISOString() : undefined,
          was: branch.archivedAt,
          ask: () =>
            bridge.setArchived({
              kind: "branch",
              repo: branch.repo,
              branch: branch.name,
              head: branch.tip,
              archived,
            }),
        });
      },
    };
  });
}

export const useLocalBranchesStore: LocalBranchesStore = createLocalBranchesStore();
