import { create, type StoreApi, type UseBoundStore } from "zustand";
import type { GitHubSetTokenResponse, GitHubStatus } from "../../../shared/github-posting";

// How Reviewer reaches GitHub, as the renderer knows it (`GitHubStatus`): the tokens main holds,
// described, never held; the reader's `gh`, as main last found it; and whether this run is one
// main refuses tokens and posting for. Main keeps every token in memory
// (`main/github/credentials.ts`) and answers with kind, login, owner and expiry; this store keeps
// that description for the places that read it — Settings ▸ GitHub, which says how Reviewer is
// connected and lists the tokens, the comment cards and the Comments foot, which draw Post only
// when the reader can post to the review's pull request (`lib/github-posting.ts`'s `canPost`),
// and the surfaces that explain an answer GitHub withheld (`lib/github-connection.ts`).
//
// **gh is detected, not polled.** Main finds the reader's `gh` once, on the first ask, and again
// only when asked to (`checkGh`: Settings' Check again, and a change to how gh is found —
// `lib/github-recheck.ts`) — detection asks the reader's login shell and can take seconds, so
// the status is null until then and Settings draws a placeholder. A check asked for while one
// runs is not dropped: it runs once that one ends, and every ask made meanwhile shares it,
// because the setting it was asked for may have changed after the running one started.
//
// **The token passes through, never stays.** `setToken` hands the pasted text straight to the
// bridge and keeps nothing; what it keeps is main's answer, which has no field for a token. The
// field it came from clears itself (`components/settings/GitHubTokens.tsx`).
//
// Its own store rather than a review slice for the settings store's reason: nothing here belongs
// to a session, and the tokens are main's for the whole app.

type GitHubState = {
  /** What main holds, or null until it has answered. */
  status: GitHubStatus | null;
  /** Ask main again — at launch, and whenever Settings opens. */
  load: () => Promise<void>;
  /** True while main is finding the reader's `gh` again (`checkGh`). */
  checking: boolean;
  /** Have main find the reader's `gh` from scratch, then keep its answer. Answers whether `gh`
   * went from not ready to ready, which is when what GitHub hid from a stranger is worth asking
   * again. Asked while a check runs, it runs once more after that one, once for all such asks. */
  checkGh: () => Promise<boolean>;
  /** Hand a pasted token to main to check and keep. Answers main's answer, which describes the
   * token or says why not; the status is re-read either way. */
  setToken: (token: string, owner: string | undefined) => Promise<GitHubSetTokenResponse>;
  /** Forget one token: the one for `owner`, or the classic one (null). */
  forget: (owner: string | null) => Promise<void>;
};

export type GitHubStore = UseBoundStore<StoreApi<GitHubState>>;

export function createGitHubStore(): GitHubStore {
  /** The check main is running now, and the one asked for while it runs. */
  let running: Promise<boolean> | null = null;
  let queued: Promise<boolean> | null = null;
  return create<GitHubState>((set, get) => {
    const check = async (): Promise<boolean> => {
      const bridge = window.reviewer;
      if (!bridge) {
        return false;
      }
      const wasReady = get().status?.gh.kind === "ready";
      set({ checking: true });
      try {
        const status = await bridge.checkGitHubGh();
        set({ status, checking: false });
        return !wasReady && status.gh.kind === "ready";
      } catch (error) {
        console.error("Finding gh again failed:", error);
        set({ checking: false });
        return false;
      }
    };
    return {
      status: null,

      load: async () => {
        const bridge = window.reviewer;
        if (!bridge) {
          return;
        }
        try {
          set({ status: await bridge.getGitHubStatus() });
        } catch (error) {
          console.error("Reading the GitHub token status failed:", error);
        }
      },

      checking: false,

      checkGh: () => {
        if (running === null) {
          running = check().finally(() => {
            running = null;
          });
          return running;
        }
        queued ??= running.then(() => {
          queued = null;
          return get().checkGh();
        });
        return queued;
      },

      setToken: async (token, owner) => {
        const bridge = window.reviewer;
        if (!bridge) {
          return { ok: false, failure: { code: "unexpected" }, clipboardCleared: false };
        }
        let answer: GitHubSetTokenResponse;
        try {
          answer = await bridge.setGitHubToken(owner === undefined ? { token } : { token, owner });
        } catch {
          // Not the error: it was thrown by a call that was handed the token, and an IPC error's
          // message can quote the request it failed on.
          console.error("Handing the GitHub token to main failed.");
          answer = { ok: false, failure: { code: "unexpected" }, clipboardCleared: false };
        }
        await get().load();
        return answer;
      },

      forget: async (owner) => {
        const bridge = window.reviewer;
        if (!bridge) {
          return;
        }
        try {
          set({ status: await bridge.forgetGitHubToken({ owner }) });
        } catch (error) {
          console.error("Forgetting the GitHub token failed:", error);
        }
      },
    };
  });
}

/** The app's one instance; tests build their own. */
export const useGitHubStore: GitHubStore = createGitHubStore();
