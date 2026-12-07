import { create, type StoreApi, type UseBoundStore } from "zustand";
import type {
  GhChoiceRefusal,
  GitHubSetTokenResponse,
  GitHubStatus,
} from "../../../shared/github-posting";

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
// `lib/github-recheck.ts`; `chooseGh` and `resetGh`, the "Where gh is" row) — detection asks the
// reader's login shell and can take seconds, so the status is null until then and Settings draws
// a placeholder. A check asked for while one runs is not dropped: it runs once that one ends, and
// every ask made meanwhile shares it, because the setting it was asked for may have changed after
// the running one started. Main reads gh's sign-in again on an ask once its answer is five
// minutes old, which is how a `gh auth switch` reaches `load` (`App.tsx` asks on focus), and
// right after GitHub refuses it, when main tells the window to `load` again
// (`IpcEvent.githubConnectionChanged`).
//
// **One question answered by every ask that can change gh's sign-in** (`load`, `checkGh`,
// `chooseGh`, `resetGh`): is gh now signed in as someone it was not, by the status kept before
// this answer — from not signed in, or as another login. Either way what GitHub showed the old
// reader is worth asking again, and `lib/github-recheck.ts` is the one place that does it.
//
// **Only the latest ask's answer is kept.** Main answers a detection another has replaced with
// what that one found (`main/github/gh/gh.ts`), so a Check again still running when the reader
// picks a gh would otherwise land after the pick and put the old gh's state back on screen. Each
// ask takes a number; an answer to any but the latest is dropped, and its ask answers false — the
// later ask reports for itself.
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
  /** Ask main again — at launch, whenever Settings opens, on focus while gh is signed in, and
   * when main says the status changed. Answers whether gh is now signed in as someone it was
   * not. */
  load: () => Promise<boolean>;
  /** True while main is finding the reader's `gh` again (`checkGh`). */
  checking: boolean;
  /** Have main find the reader's `gh` from scratch, then keep its answer. Answers whether gh is
   * now signed in as someone it was not. Asked while a check runs, it runs once more after that
   * one, once for all such asks. */
  checkGh: () => Promise<boolean>;
  /** Hand a pasted token to main to check and keep. Answers main's answer, which describes the
   * token or says why not; the status is re-read either way. */
  setToken: (token: string, owner: string | undefined) => Promise<GitHubSetTokenResponse>;
  /** Forget one token: the one for `owner`, or the classic one (null). */
  forget: (owner: string | null) => Promise<void>;
  /** Have main show its open dialog for the reader to pick their gh. Answers why the file was
   * refused, or null; and whether gh is now signed in as someone it was not. */
  chooseGh: () => Promise<{ refused: GhChoiceRefusal | null; signedInAnew: boolean }>;
  /** Have main forget the picked gh and find one again. Answers whether gh is now signed in as
   * someone it was not. */
  resetGh: () => Promise<boolean>;
};

/** gh's login in `status`, when it is signed in. */
function ghLogin(status: GitHubStatus | null): string | null {
  return status?.gh.kind === "ready" ? status.gh.login : null;
}

/** Whether gh is signed in in `after` as someone it was not in `before`. Logins compare without
 * case, as GitHub's do. */
function signedInAnew(before: GitHubStatus | null, after: GitHubStatus): boolean {
  const login = ghLogin(after);
  return login !== null && ghLogin(before)?.toLowerCase() !== login.toLowerCase();
}

export type GitHubStore = UseBoundStore<StoreApi<GitHubState>>;

export function createGitHubStore(): GitHubStore {
  /** The check main is running now, and the one asked for while it runs. */
  let running: Promise<boolean> | null = null;
  let queued: Promise<boolean> | null = null;
  /** The number of the latest ask that answers a status. */
  let latest = 0;
  return create<GitHubState>((set, get) => {
    /** Asks main with `call` and keeps its answer when no later ask was made meanwhile. Answers
     * the answer and whether it was kept and signs gh in anew, or null when main could not be
     * asked. */
    const ask = async <Answer>(
      call: () => Promise<Answer>,
      statusOf: (answer: Answer) => GitHubStatus,
      failed: string,
    ): Promise<{ answer: Answer; signedInAnew: boolean } | null> => {
      const asked = ++latest;
      let answer: Answer;
      try {
        answer = await call();
      } catch (error) {
        console.error(failed, error);
        return null;
      }
      if (asked !== latest) {
        return { answer, signedInAnew: false };
      }
      const status = statusOf(answer);
      const anew = signedInAnew(get().status, status);
      set({ status });
      return { answer, signedInAnew: anew };
    };
    const same = (status: GitHubStatus): GitHubStatus => status;

    const check = async (): Promise<boolean> => {
      const bridge = window.reviewer;
      if (!bridge) {
        return false;
      }
      set({ checking: true });
      const answered = await ask(() => bridge.checkGitHubGh(), same, "Finding gh again failed:");
      set({ checking: false });
      return answered?.signedInAnew ?? false;
    };
    return {
      status: null,

      load: async () => {
        const bridge = window.reviewer;
        if (!bridge) {
          return false;
        }
        const answered = await ask(
          () => bridge.getGitHubStatus(),
          same,
          "Reading the GitHub token status failed:",
        );
        return answered?.signedInAnew ?? false;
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
        await ask(
          () => bridge.forgetGitHubToken({ owner }),
          same,
          "Forgetting the GitHub token failed:",
        );
      },

      chooseGh: async () => {
        const bridge = window.reviewer;
        if (!bridge) {
          return { refused: null, signedInAnew: false };
        }
        const answered = await ask(
          () => bridge.chooseGitHubGh(),
          (answer) => answer.status,
          "Choosing gh failed:",
        );
        if (answered === null) {
          return { refused: null, signedInAnew: false };
        }
        const { answer } = answered;
        return {
          refused: answer.ok ? null : answer.refused,
          signedInAnew: answered.signedInAnew,
        };
      },

      resetGh: async () => {
        const bridge = window.reviewer;
        if (!bridge) {
          return false;
        }
        const answered = await ask(() => bridge.resetGitHubGh(), same, "Resetting gh failed:");
        return answered?.signedInAnew ?? false;
      },
    };
  });
}

/** The app's one instance; tests build their own. */
export const useGitHubStore: GitHubStore = createGitHubStore();
