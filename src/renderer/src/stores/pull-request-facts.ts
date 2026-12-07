import { create, type StoreApi, type UseBoundStore } from "zustand";
import type { CommitSha } from "../../../shared/git";
import type {
  GitHubCompareResponse,
  GitHubComparison,
  GitHubFailure,
  GitHubPullRequestInfo,
  GitHubPullRequestResponse,
} from "../../../shared/github-ipc";
import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";

// What GitHub says about the pull requests the open reviews are of — title, state, author,
// branches — kept by pull request, not by session. Two tabs of #482 are one pull request with one
// answer: on a session slice they would ask twice and could disagree, and the answer is derived
// (`github:pull-request`, re-asked each launch), so it has nothing to persist. What belongs to no
// session is not a slice (`stores/github.ts` and `stores/pull-request.ts` hold the same line).
//
// **Asked once per pull request per launch.** `load` asks only for a pull request it has never
// asked about; a surface that shows facts calls it when it is drawn (`lib/use-pull-request-facts.ts`),
// which is when its session derives — never on a timer or a tab switch, because without a sign-in
// GitHub allows sixty requests an hour per network. `refresh` asks again past main's minute-long
// memo, keeping a loaded answer on screen while it asks; `refreshFailed` does that for every pull
// request GitHub did not answer about, which is what a new credential is for — a sign-in that can
// see what a stranger could not. The one other caller of `refresh` is the window coming back to
// the front while the reader is signed in (`lib/focus-refresh.ts` decides when).
//
// **How the head relates to a reviewed commit** (`compares`) is kept beside the facts, by pull
// request and pair of commits: GitHub's compare of two fixed commits never changes, so a pair is
// asked once per launch (`loadCompare`), and a new head is a new pair. The overview asks it only
// when the two heads differ (`lib/pull-request-moved.ts`).
//
// Reads no other store, and nothing here decides what a surface draws: `lib/pull-request-facts.ts`
// turns an entry and the connection into the identity block's lines.

/** One answer as it stands: not asked, on its way, GitHub's answer and when it came, or why not. */
export type Loadable<Value> =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "loaded"; value: Value; fetchedAt: number }
  | { phase: "failed"; failure: GitHubFailure };

/** Everything the window knows about one pull request from GitHub. Each part is its own
 * `Loadable`, asked on its own; the checks, reviewers and threads are the next part
 * (`activity`), beside `info`. */
export type PullRequestFacts = {
  pr: PullRequest;
  info: Loadable<GitHubPullRequestInfo>;
};

/** The key an entry is kept under: the pull request's label, case-folded, because GitHub's
 * names are case-insensitive and `Acme/Widget#1` is `acme/widget#1`. */
export function factsKey(pr: PullRequest): string {
  return pullRequestLabel(pr).toLowerCase();
}

/** The key a compare is kept under: the pull request's, then the two commits in order. */
export function compareKey(pr: PullRequest, base: CommitSha, head: CommitSha): string {
  return `${factsKey(pr)}|${base}...${head}`;
}

type PullRequestFactsState = {
  facts: Readonly<Record<string, PullRequestFacts>>;
  /** GitHub's compare of a reviewed commit with a head, by `compareKey`. */
  compares: Readonly<Record<string, Loadable<GitHubComparison>>>;
  /** Ask GitHub how `head` relates to `base` on `pr`, unless that pair was asked this launch. */
  loadCompare: (pr: PullRequest, base: CommitSha, head: CommitSha) => Promise<void>;
  /** Ask GitHub about `pr`, unless it has been asked this launch. */
  load: (pr: PullRequest) => Promise<void>;
  /** Ask GitHub about `pr` now, whatever was asked before. */
  refresh: (pr: PullRequest) => Promise<void>;
  /** Ask again about every pull request GitHub gave no answer for. */
  refreshFailed: () => Promise<void>;
};

export type PullRequestFactsStore = UseBoundStore<StoreApi<PullRequestFactsState>>;

/** A store; `now` is the clock `fetchedAt` is read from, injected so a test can pin it. */
export function createPullRequestFactsStore(now: () => number = Date.now): PullRequestFactsStore {
  return create<PullRequestFactsState>((set, get) => {
    const put = (pr: PullRequest, info: Loadable<GitHubPullRequestInfo>): void =>
      set((state) => ({ facts: { ...state.facts, [factsKey(pr)]: { pr, info } } }));

    /** The pull requests being asked about now, by `factsKey`. Apart from the phase, because a
     * refresh leaves a loaded answer on screen while it asks. */
    const asking = new Set<string>();

    const ask = async (pr: PullRequest, fresh: boolean): Promise<void> => {
      const bridge = window.reviewer;
      const key = factsKey(pr);
      if (!bridge || asking.has(key)) {
        return;
      }
      asking.add(key);
      const before = get().facts[key]?.info;
      // Asked again over an answer already on screen, the answer stays until the new one lands:
      // the identity block's second line would otherwise blink out and back on every refresh.
      if (before?.phase !== "loaded") {
        put(pr, { phase: "loading" });
      }
      let response: GitHubPullRequestResponse;
      try {
        response = await bridge.getGitHubPullRequest(
          fresh ? { pullRequest: pr, fresh } : { pullRequest: pr },
        );
      } catch (error) {
        // The IPC call itself failed: the same "no answer" as any other, never a promise left
        // rejected and an entry left loading.
        console.error("Asking GitHub about a pull request failed:", error);
        response = { ok: false, failure: { code: "unexpected" } };
      }
      asking.delete(key);
      if (response.ok) {
        put(pr, { phase: "loaded", value: response.value, fetchedAt: now() });
      } else if (before?.phase !== "loaded") {
        put(pr, { phase: "failed", failure: response.failure });
      }
      // A refresh that failed over a loaded answer keeps that answer, and its `fetchedAt`, so the
      // next refresh is still due: GitHub's last word is truer than none.
    };

    const putCompare = (key: string, compare: Loadable<GitHubComparison>): void =>
      set((state) => ({ compares: { ...state.compares, [key]: compare } }));

    return {
      facts: {},
      compares: {},
      loadCompare: async (pr, base, head) => {
        const bridge = window.reviewer;
        const key = compareKey(pr, base, head);
        if (!bridge || get().compares[key] !== undefined) {
          return;
        }
        putCompare(key, { phase: "loading" });
        let response: GitHubCompareResponse;
        try {
          response = await bridge.compareGitHubCommits({ pullRequest: pr, base, head });
        } catch (error) {
          console.error("Asking GitHub to compare two commits failed:", error);
          response = { ok: false, failure: { code: "unexpected" } };
        }
        putCompare(
          key,
          response.ok
            ? { phase: "loaded", value: response.value, fetchedAt: now() }
            : { phase: "failed", failure: response.failure },
        );
      },
      load: async (pr) => {
        if (get().facts[factsKey(pr)] === undefined) {
          await ask(pr, false);
        }
      },
      refresh: async (pr) => {
        await ask(pr, true);
      },
      refreshFailed: async () => {
        const failed = Object.values(get().facts).filter((entry) => entry.info.phase === "failed");
        await Promise.all(failed.map((entry) => get().refresh(entry.pr)));
      },
    };
  });
}

/** The app's one instance; tests build their own. */
export const usePullRequestFactsStore: PullRequestFactsStore = createPullRequestFactsStore();
