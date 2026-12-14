import { create } from "zustand";
import type { CliInstallProblem, CliStatus } from "../../../shared/cli";

// Where `rvw` stands on this machine, as main answers it, and how the last install from the
// window went. Its own store because it belongs to no session.

type CliState = {
  /** null before main answers, and outside Electron (the preview harness). */
  cli: CliStatus | null;
  /** True while the admin prompt is up. */
  installing: boolean;
  /** Why the last install did not land, or null. Cleared when another is attempted. */
  problem: CliInstallProblem | null;
  /** Re-reads where the launcher stands. Cheap (one `existsSync` in main) and worth repeating:
   * `rvw` is installed from a terminal as often as from this app. */
  refreshCli: () => Promise<void>;
  /** Runs the privileged install and re-reads where it left the launcher. */
  installCli: () => Promise<void>;
};

/** Whether the standing "rvw is not installed" notice is on screen (see CliBanner). There is no
 * way to dismiss it: without the launcher on the PATH no agent can send the app a review, so it
 * stands until that is not true any more. */
export function cliNoticeShowing(state: Pick<CliState, "cli">): boolean {
  const cli = state.cli;
  if (cli === null || !cli.supported) {
    return false;
  }
  return !cli.installed || cli.shadowedBy !== null;
}

export const useCliStore = create<CliState>((set, get) => ({
  cli: null,
  installing: false,
  problem: null,

  refreshCli: async () => {
    const bridge = window.reviewer;
    if (!bridge) {
      return;
    }
    const cli = await bridge.getCliStatus();
    // A launcher that turned up meanwhile also clears what the last failed attempt left on screen.
    set(cli.installed ? { cli, problem: null } : { cli });
  },

  installCli: async () => {
    const bridge = window.reviewer;
    if (!bridge || get().installing) {
      return;
    }
    set({ installing: true, problem: null });
    try {
      const result = await bridge.installCli();
      set({ cli: result.status, installing: false, problem: result.problem });
    } catch (error) {
      console.error("rvw could not be installed:", error);
      set({ installing: false, problem: "writeFailed" });
    }
  },
}));
