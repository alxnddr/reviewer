import { create } from "zustand";
import type { CliInstallProblem, CliStatus } from "../../../shared/cli";
import { orFallback } from "./ipc-guard";

type CliState = {
  cli: CliStatus | null;
  installing: boolean;
  problem: CliInstallProblem | null;
  refreshCli: () => Promise<void>;
  installCli: () => Promise<void>;
};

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
    set(cli.installed ? { cli, problem: null } : { cli });
  },

  installCli: async () => {
    const bridge = window.reviewer;
    if (!bridge || get().installing) {
      return;
    }
    set({ installing: true, problem: null });
    const result = await orFallback("rvw could not be installed:", () => bridge.installCli(), null);
    set(
      result === null
        ? { installing: false, problem: "writeFailed" }
        : { cli: result.status, installing: false, problem: result.problem },
    );
  },
}));
