import { create, type StoreApi, type UseBoundStore } from "zustand";
import { connectedLogin, type GitHubStatus } from "../../../shared/github-posting";

// How Reviewer reaches GitHub, as the renderer knows it (`GitHubStatus`): the reader's `gh`, as
// main last found it, or a run main refuses gh and posting for. Read by Settings ▸ GitHub, the
// comment cards and the Comments foot, which draw Post only when the reader can post
// (`lib/github-posting.ts`'s `canPost`), and the surfaces that explain an answer GitHub withheld.
//
// **Asked, never polled.** The window asks at launch, when Settings opens, on focus, and when
// main says the status changed (`IpcEvent.githubConnectionChanged`). Main detects gh again on
// each ask while it is not connected, so the reader who installs gh or signs in in Terminal sees
// it on coming back; detection asks the reader's login shell and can take seconds, so the status
// is null until main first answers.
//
// **Only the latest ask's answer is kept**, so an answer that arrives after a newer one cannot put
// an older state back on screen. Each ask takes a number; an answer to any but the latest is
// dropped. Each kept answer says whether gh is now signed in as someone it was not, the one
// question `lib/github-recheck.ts` acts on.

type GitHubState = {
  /** What main answered, or null until it has. */
  status: GitHubStatus | null;
  /** Ask main again. Answers whether gh is now signed in as someone it was not. */
  load: () => Promise<boolean>;
};

/** Whether gh is signed in in `after` as someone it was not in `before`. Logins compare without
 * case, as GitHub's do. */
function signedInAnew(before: GitHubStatus | null, after: GitHubStatus): boolean {
  const login = connectedLogin(after);
  return login !== null && connectedLogin(before)?.toLowerCase() !== login.toLowerCase();
}

export type GitHubStore = UseBoundStore<StoreApi<GitHubState>>;

export function createGitHubStore(): GitHubStore {
  /** The number of the latest ask. */
  let latest = 0;
  return create<GitHubState>((set, get) => ({
    status: null,
    load: async () => {
      const bridge = window.reviewer;
      if (!bridge) {
        return false;
      }
      const asked = ++latest;
      let status: GitHubStatus;
      try {
        status = await bridge.getGitHubStatus();
      } catch (error) {
        console.error("Reading how Reviewer reaches GitHub failed:", error);
        return false;
      }
      if (asked !== latest) {
        return false;
      }
      const anew = signedInAnew(get().status, status);
      set({ status });
      return anew;
    },
  }));
}

/** The app's one instance; tests build their own. */
export const useGitHubStore: GitHubStore = createGitHubStore();
