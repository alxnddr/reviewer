import { create, type StoreApi, type UseBoundStore } from "zustand";
import type {
  LocalBranchesResponse,
  LocalPrepareFailure,
  ProjectFolders,
} from "../../../shared/local-branches-ipc";
import type { PressCommand } from "./agent-command";
import type { Loadable } from "./pull-request-facts";

// The reader's own branches as main last scanned them (`local:branches`), and the projects
// folders main keeps (`local:folders`). The start screen draws them beside the reviews; Settings ▸
// Branches lists and edits the folders, each change through main's own dialog or a removal of one
// main listed. Under the review queue's rules (`stores/review-queue.ts`), for one answer:
//
//   - **Asked by the surface that draws it**: on entering the start screen once the answer is
//     `BRANCHES_FRESH_MS` old (`load`), and past main's memo (`refresh`) after a press, when a
//     review arrives, and when the folders change.
//   - **One ask at a time**, and a forced ask replaces one out: the answer to the replaced ask is
//     dropped, since it may be of the folders as they were.
//   - **A loaded answer stays on screen** while it is asked again and through a failure.
//
// What a row's press came to (`outcomes`) is kept here by the branch's key, so it outlives the
// screen, as the queue's does.

/** As the queue's: main's own memo is a minute, so an earlier ask would be answered from it. */
export const BRANCHES_FRESH_MS = 60_000;

type Unexpected = { code: "unexpected" };

/** What a branch row's Review came to: main making it ready and writing its history
 * (`preparing`); the prompt, with the sentence about its history file and what became of the
 * reader's command; or why main could not make it ready. */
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
  /** The folders main keeps, or null until it has answered. */
  folders: ProjectFolders | null;
  scan: Loadable<LocalBranchesResponse, Unexpected>;
  outcomes: Readonly<Record<string, BranchOutcome>>;
  /** Asks for the folders, and for the scan unless the one held is fresh. */
  load: () => Promise<void>;
  /** Asks for the scan past main's memo. */
  refresh: () => Promise<void>;
  /** Main's dialog to add folders; the scan is asked again when the reader chose any. */
  chooseFolders: () => Promise<void>;
  removeFolder: (path: string) => Promise<void>;
  /** Keep what the row for `key` came to, or forget it (null). */
  setOutcome: (key: string, outcome: BranchOutcome | null) => void;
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
    };
  });
}

/** The app's one instance; tests build their own. */
export const useLocalBranchesStore: LocalBranchesStore = createLocalBranchesStore();
