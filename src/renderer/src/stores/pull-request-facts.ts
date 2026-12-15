import { create, type StoreApi, type UseBoundStore } from "zustand";
import type { CommitSha } from "../../../shared/git";
import type {
  GitHubCompareRequest,
  GitHubComparison,
  GitHubFailure,
  GitHubPullRequestActivity,
  GitHubPullRequestInfo,
} from "../../../shared/github-ipc";
import type { ReviewerBridge } from "../../../shared/ipc";
import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";

// What GitHub says about the pull requests the open reviews are of — title, state, author,
// branches (`info`), what is happening on them (`activity`: checks, reviewers, threads), and how
// their head relates to the commit a review read (`compares`) — kept by pull request, not by
// session. Two tabs of #482 are one pull request with one answer: on a session slice they would
// ask twice and could disagree, and every answer is derived (`github:pull-request`,
// `github:pull-request-activity`, `github:compare`, re-asked each launch), so it has nothing to
// persist. What belongs to no session is not a slice (`stores/github.ts` and
// `stores/pull-request.ts` hold the same line).
//
// **One discipline for every part.** Each part is its own `Loadable`, asked through its own
// channel by the one `ask` below, and so under the same four rules:
//
//   - **Asked once per launch.** `load`, `loadActivity` and `loadCompare` ask only for a part never
//     asked; a surface that shows it calls them when it is drawn (`lib/use-pull-request-facts.ts`,
//     `lib/use-pull-request-moved.ts`), which is when its session derives — never on a timer or a
//     tab switch, because without a sign-in GitHub allows sixty requests an hour per network.
//   - **One ask at a time per part.** An ask while the same part is out asks nothing more, whether
//     it is a load, a refresh or a retry (`asking`, apart from the phase, because of the next rule).
//   - **A loaded answer stays on screen** while it is asked again, and through an ask that fails:
//     the lines under the pull request's name would otherwise blink out and back on every
//     refresh, and GitHub's last word is truer than none. The kept answer keeps its `fetchedAt`,
//     so the next refresh is still due.
//   - **`refreshFailed` asks again for every part GitHub gave no answer for**, past main's
//     minute-long memo — which is what a new credential is for, a sign-in that can see what a
//     stranger could not, or that the anonymous limit no longer stops. A part out at that moment
//     is neither failed nor answered, and was asked as whoever came before; it is marked
//     (`againIfFailed`), and if its answer is a failure it is asked once more, past the memo.
//     Without that, a part asked just before Check again found a new sign-in kept the old
//     reader's refusal until the next credential.
//
// **`refresh` asks again about one pull request past main's memo**: its info, and its activity
// when that was asked before. Its one caller is the window coming back to the front while the
// reader is signed in (`lib/focus-refresh.ts` decides when), so the checks and reviews, which move
// faster than the title, are re-asked with it. Once the info has answered it also asks again the
// compare of the reviewed commit with GitHub's head, the pair the overview's callout is drawn
// from, when that compare failed: a failure is no answer, and without this the callout says only
// that the head moved until a new credential arrives. A failed compare of a head GitHub no longer
// reports is not on screen, so it waits for `refreshFailed`.
//
// **`refreshByReader` is the reader's Refresh** (the pull request block's button, View ▸ Refresh
// from GitHub): `refresh` whatever `lib/focus-refresh.ts`'s clock says, with what another store
// keeps asked beside it, one at a time per pull request. Its state (`readerRefreshes`) is the
// button's spinner and the one line a failure leaves, until the next press.
//
// **The activity is asked only by a surface that can say it may be.** GitHub's GraphQL answers
// nobody anonymously, so `loadActivity` is called only while the connection can ask (the caller
// decides, from `stores/github.ts`'s status — this store reads no other); main answers `noToken`
// without a request should it still find nobody to ask as.
//
// **A compare is kept by pull request and pair of commits**: GitHub's compare of two fixed
// commits never changes, so a loaded pair is never asked again, and a new head is a new pair. A
// failed pair is asked again, by `refreshFailed` and, for the pair on screen, by `refresh`. The
// overview asks it only when the two heads differ (`lib/pull-request-moved.ts`).
//
// Nothing here decides what a surface draws: `lib/pull-request-facts.ts`,
// `lib/pull-request-moved.ts` and `lib/pull-request-activity.ts` turn the parts into lines.

/** One answer as it stands: not asked, on its way, GitHub's answer and when it came, or why not. */
export type Loadable<Value, Failure = GitHubFailure> =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "loaded"; value: Value; fetchedAt: number }
  | { phase: "failed"; failure: Failure };

/** Everything the window knows about one pull request from GitHub, apart from its compares. Each
 * part is its own `Loadable`, asked on its own. */
export type PullRequestFacts = {
  pr: PullRequest;
  info: Loadable<GitHubPullRequestInfo>;
  activity: Loadable<GitHubPullRequestActivity, GitHubFailure>;
};

/** The reader's Refresh of one pull request: out, or the failure the last one came back with.
 * Absent when none was pressed or the last came back whole. */
export type ReaderRefresh = { phase: "asking" } | { phase: "failed"; failure: GitHubFailure };

/** The parts of an entry, each asked through its own channel. */
type FactsPart = Exclude<keyof PullRequestFacts, "pr">;

const IDLE = { phase: "idle" } as const;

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
  /** The reader's Refresh, by `factsKey`. */
  readerRefreshes: Readonly<Record<string, ReaderRefresh>>;
  /** Ask GitHub about `pr`, unless it has been asked this launch. */
  load: (pr: PullRequest) => Promise<void>;
  /** Ask GitHub what is happening on `pr`, unless it has been asked this launch. Only while the
   * connection can ask (see the header). */
  loadActivity: (pr: PullRequest) => Promise<void>;
  /** Ask GitHub how `head` relates to `base` on `pr`, unless that pair was asked this launch. */
  loadCompare: (pr: PullRequest, base: CommitSha, head: CommitSha) => Promise<void>;
  /** Ask GitHub about `pr` now, whatever was asked before — and its activity, when that was
   * asked before, and the compare of `reviewedHead` with GitHub's head, when that one failed.
   * Answers the first failure GitHub gave, or null. */
  refresh: (pr: PullRequest, reviewedHead: CommitSha | null) => Promise<GitHubFailure | null>;
  /** The reader pressed Refresh: `refresh`, and `alongside` (what another store keeps about the
   * pull request) at the same time, unless a press for `pr` is already out. */
  refreshByReader: (
    pr: PullRequest,
    reviewedHead: CommitSha | null,
    alongside: () => Promise<GitHubFailure | null>,
  ) => Promise<void>;
  /** Ask again for every part GitHub gave no answer for: info, activity and compares alike. */
  refreshFailed: () => Promise<void>;
};

export type PullRequestFactsStore = UseBoundStore<StoreApi<PullRequestFactsState>>;

/** An answer as every channel here gives it: GitHub's, or why not. */
type Answer<Value, Failure> = { ok: true; value: Value } | { ok: false; failure: Failure };

/** One part to ask about: where it is kept, and how it is asked. */
type Ask<Value, Failure> = {
  /** The part and what it is of, unique across the store: what `asking` holds. */
  key: string;
  /** What the log line says was being asked, should the IPC call itself fail. */
  what: string;
  read: () => Loadable<Value, Failure> | undefined;
  write: (part: Loadable<Value, Failure>) => void;
  call: (bridge: ReviewerBridge) => Promise<Answer<Value, Failure>>;
  /** The failure a rejected IPC call stands for — `unexpected`, in the part's failure type. */
  unexpected: Failure;
  /** The same part asked past main's memo, for `againIfFailed`. */
  fresh: () => Promise<void>;
};

const UNEXPECTED = { code: "unexpected" } as const;

/** A store; `now` is the clock `fetchedAt` is read from, injected so a test can pin it. */
export function createPullRequestFactsStore(now: () => number = Date.now): PullRequestFactsStore {
  return create<PullRequestFactsState>((set, get) => {
    /** The parts being asked about now, by `Ask.key`. */
    const asking = new Set<string>();
    /** The parts that were out when `refreshFailed` ran: asked once more if they answer a failure. */
    const againIfFailed = new Set<string>();

    /** Asks one part; answers the failure it came back with, or null for an answer or for an ask
     * that joined one already out. */
    const ask = async <Value, Failure>(part: Ask<Value, Failure>): Promise<Failure | null> => {
      const bridge = window.reviewer;
      if (!bridge || asking.has(part.key)) {
        return null;
      }
      asking.add(part.key);
      const before = part.read();
      if (before?.phase !== "loaded") {
        part.write({ phase: "loading" });
      }
      let response: Answer<Value, Failure>;
      try {
        response = await part.call(bridge);
      } catch (error) {
        // The IPC call itself failed: the same "no answer" as any other, never a promise left
        // rejected and a part left loading.
        console.error(`Asking GitHub ${part.what} failed:`, error);
        response = { ok: false, failure: part.unexpected };
      }
      asking.delete(part.key);
      const again = againIfFailed.delete(part.key);
      if (response.ok) {
        part.write({ phase: "loaded", value: response.value, fetchedAt: now() });
        return null;
      }
      if (before?.phase !== "loaded") {
        part.write({ phase: "failed", failure: response.failure });
      }
      if (again) {
        await part.fresh();
      }
      return response.failure;
    };

    const entry = (pr: PullRequest): PullRequestFacts | undefined => get().facts[factsKey(pr)];
    const phase = (pr: PullRequest, part: FactsPart): Loadable<unknown, unknown>["phase"] =>
      entry(pr)?.[part].phase ?? "idle";

    const put = (pr: PullRequest, part: Partial<Omit<PullRequestFacts, "pr">>): void =>
      set((state) => {
        const key = factsKey(pr);
        const kept = state.facts[key] ?? { pr, info: IDLE, activity: IDLE };
        return { facts: { ...state.facts, [key]: { ...kept, pr, ...part } } };
      });

    const askInfo = (pr: PullRequest, fresh: boolean): Promise<GitHubFailure | null> =>
      ask({
        key: `info|${factsKey(pr)}`,
        what: "about a pull request",
        read: () => entry(pr)?.info,
        write: (info) => put(pr, { info }),
        call: (bridge) =>
          bridge.getGitHubPullRequest(fresh ? { pullRequest: pr, fresh } : { pullRequest: pr }),
        unexpected: UNEXPECTED,
        fresh: async () => {
          await askInfo(pr, true);
        },
      });

    const askActivity = (pr: PullRequest, fresh: boolean): Promise<GitHubFailure | null> =>
      ask({
        key: `activity|${factsKey(pr)}`,
        what: "what is happening on a pull request",
        read: () => entry(pr)?.activity,
        write: (activity) => put(pr, { activity }),
        call: (bridge) =>
          bridge.getGitHubPullRequestActivity(
            fresh ? { pullRequest: pr, fresh } : { pullRequest: pr },
          ),
        unexpected: UNEXPECTED,
        fresh: async () => {
          await askActivity(pr, true);
        },
      });

    /** The request each compare was asked with, by `compareKey`, so `refreshFailed` can ask a
     * failed one again: the key is case-folded and cannot be read back into a pull request. */
    const compareRequests = new Map<string, GitHubCompareRequest>();

    const askCompare = (key: string): Promise<GitHubFailure | null> => {
      const request = compareRequests.get(key);
      if (request === undefined) {
        return Promise.resolve(null);
      }
      return ask({
        key: `compare|${key}`,
        what: "to compare two commits",
        read: () => get().compares[key],
        write: (compare) => set((state) => ({ compares: { ...state.compares, [key]: compare } })),
        call: (bridge) => bridge.compareGitHubCommits(request),
        unexpected: UNEXPECTED,
        // The way `refreshFailed` asks a failed compare again.
        fresh: async () => {
          await askCompare(key);
        },
      });
    };

    const refresh = async (
      pr: PullRequest,
      reviewedHead: CommitSha | null,
    ): Promise<GitHubFailure | null> => {
      const againFailedCompare = (): Promise<GitHubFailure | null> => {
        const info = entry(pr)?.info;
        if (reviewedHead === null || info?.phase !== "loaded") {
          return Promise.resolve(null);
        }
        const key = compareKey(pr, reviewedHead, info.value.head);
        return get().compares[key]?.phase === "failed" ? askCompare(key) : Promise.resolve(null);
      };
      const failures = await Promise.all([
        askInfo(pr, true).then(async (failure) => failure ?? (await againFailedCompare())),
        phase(pr, "activity") === "idle" ? null : askActivity(pr, true),
      ]);
      return failures.find((failure) => failure !== null) ?? null;
    };

    const putRefresh = (pr: PullRequest, next: ReaderRefresh | null): void =>
      set((state) => {
        const { [factsKey(pr)]: _left, ...rest } = state.readerRefreshes;
        return { readerRefreshes: next === null ? rest : { ...rest, [factsKey(pr)]: next } };
      });

    return {
      facts: {},
      compares: {},
      readerRefreshes: {},
      load: async (pr) => {
        if (phase(pr, "info") === "idle") {
          await askInfo(pr, false);
        }
      },
      loadActivity: async (pr) => {
        if (phase(pr, "activity") === "idle") {
          await askActivity(pr, false);
        }
      },
      loadCompare: async (pr, base, head) => {
        const key = compareKey(pr, base, head);
        if (get().compares[key] === undefined) {
          compareRequests.set(key, { pullRequest: pr, base, head });
          await askCompare(key);
        }
      },
      refresh,
      refreshByReader: async (pr, reviewedHead, alongside) => {
        if (get().readerRefreshes[factsKey(pr)]?.phase === "asking") {
          return;
        }
        putRefresh(pr, { phase: "asking" });
        const failures = await Promise.all([refresh(pr, reviewedHead), alongside()]);
        const failure = failures.find((candidate) => candidate !== null) ?? null;
        putRefresh(pr, failure === null ? null : { phase: "failed", failure });
      },
      refreshFailed: async () => {
        for (const key of asking) {
          againIfFailed.add(key);
        }
        const entries = Object.values(get().facts);
        const compares = Object.entries(get().compares);
        await Promise.all([
          ...entries
            .filter((kept) => kept.info.phase === "failed")
            .map((kept) => askInfo(kept.pr, true)),
          ...entries
            .filter((kept) => kept.activity.phase === "failed")
            .map((kept) => askActivity(kept.pr, true)),
          ...compares
            .filter(([, compare]) => compare.phase === "failed")
            .map(([key]) => askCompare(key)),
        ]);
      },
    };
  });
}

/** The app's one instance; tests build their own. */
export const usePullRequestFactsStore: PullRequestFactsStore = createPullRequestFactsStore();
