import { create, type StoreApi, type UseBoundStore } from "zustand";
import { connectedLogin, type GitHubStatus } from "../../../shared/github-posting";
import { orFallback } from "./ipc-guard";

type GitHubState = {
  status: GitHubStatus | null;
  load: () => Promise<boolean>;
};

function signedInAnew(before: GitHubStatus | null, after: GitHubStatus): boolean {
  const login = connectedLogin(after);
  return login !== null && connectedLogin(before)?.toLowerCase() !== login.toLowerCase();
}

type GitHubStore = UseBoundStore<StoreApi<GitHubState>>;

export function createGitHubStore(): GitHubStore {
  let latest = 0;
  return create<GitHubState>((set, get) => ({
    status: null,
    load: async () => {
      const bridge = window.reviewer;
      if (!bridge) {
        return false;
      }
      const asked = ++latest;
      const status = await orFallback(
        "Reading how Reviewer reaches GitHub failed:",
        () => bridge.getGitHubStatus(),
        null,
      );
      if (status === null || asked !== latest) {
        return false;
      }
      const anew = signedInAnew(get().status, status);
      set({ status });
      return anew;
    },
  }));
}

export const useGitHubStore: GitHubStore = createGitHubStore();
