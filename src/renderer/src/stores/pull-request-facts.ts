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

export type Loadable<Value, Failure = GitHubFailure> =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "loaded"; value: Value; fetchedAt: number }
  | { phase: "failed"; failure: Failure };

export type PullRequestFacts = {
  pr: PullRequest;
  info: Loadable<GitHubPullRequestInfo>;
  activity: Loadable<GitHubPullRequestActivity, GitHubFailure>;
};

export type ReaderRefresh = { phase: "asking" } | { phase: "failed"; failure: GitHubFailure };

type FactsPart = Exclude<keyof PullRequestFacts, "pr">;

const IDLE = { phase: "idle" } as const;

export function factsKey(pr: PullRequest): string {
  return pullRequestLabel(pr).toLowerCase();
}

export function compareKey(pr: PullRequest, base: CommitSha, head: CommitSha): string {
  return `${factsKey(pr)}|${base}...${head}`;
}

type PullRequestFactsState = {
  facts: Readonly<Record<string, PullRequestFacts>>;
  compares: Readonly<Record<string, Loadable<GitHubComparison>>>;
  readerRefreshes: Readonly<Record<string, ReaderRefresh>>;
  load: (pr: PullRequest) => Promise<void>;
  loadActivity: (pr: PullRequest) => Promise<void>;
  loadCompare: (pr: PullRequest, base: CommitSha, head: CommitSha) => Promise<void>;
  refresh: (pr: PullRequest, reviewedHead: CommitSha | null) => Promise<GitHubFailure | null>;
  refreshByReader: (
    pr: PullRequest,
    reviewedHead: CommitSha | null,
    alongside: () => Promise<GitHubFailure | null>,
  ) => Promise<void>;
  refreshFailed: () => Promise<void>;
};

export type PullRequestFactsStore = UseBoundStore<StoreApi<PullRequestFactsState>>;

type Answer<Value, Failure> = { ok: true; value: Value } | { ok: false; failure: Failure };

type Ask<Value, Failure> = {
  key: string;
  what: string;
  read: () => Loadable<Value, Failure> | undefined;
  write: (part: Loadable<Value, Failure>) => void;
  call: (bridge: ReviewerBridge) => Promise<Answer<Value, Failure>>;
  unexpected: Failure;
  fresh: () => Promise<void>;
};

const UNEXPECTED = { code: "unexpected" } as const;

export function createPullRequestFactsStore(now: () => number = Date.now): PullRequestFactsStore {
  return create<PullRequestFactsState>((set, get) => {
    const asking = new Set<string>();
    const againIfFailed = new Set<string>();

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

export const usePullRequestFactsStore: PullRequestFactsStore = createPullRequestFactsStore();
