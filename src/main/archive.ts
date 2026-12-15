import {
  askedAgainSince,
  movedSince,
  readArchiveRecord,
  type ArchivedPullRequest,
  type ArchiveRecord,
  type ArchiveSetRequest,
  type ArchiveSetResponse,
} from "../shared/archive";
import type { GitHubQueue, GitHubQueueItem } from "../shared/github-ipc";
import { localBranchKey, type LocalBranchesResponse } from "../shared/local-branches-ipc";
import { pullRequestKey } from "../shared/pull-request";
import type { RecentReviewsResponse } from "../shared/review-ipc";
import { reviewIdentity } from "./review/guard";
import { appStore } from "./store";

const STORE_KEY = "archive";

export type Archive = {
  markQueue: (login: string, queue: GitHubQueue) => GitHubQueue;
  pullRequestArchived: (login: string, item: GitHubQueueItem) => boolean;
  markRecents: (listing: RecentReviewsResponse) => Promise<RecentReviewsResponse>;
  markBranches: (scan: LocalBranchesResponse) => LocalBranchesResponse;
  set: (
    request: ArchiveSetRequest,
    login: () => Promise<string | null>,
  ) => Promise<ArchiveSetResponse>;
};

export type ArchiveDeps = {
  read: () => ArchiveRecord;
  write: (record: ArchiveRecord) => boolean;
  identify: (path: string) => Promise<string>;
  now: () => Date;
};

function readStored(): ArchiveRecord {
  try {
    return readArchiveRecord(appStore().get(STORE_KEY));
  } catch (error) {
    console.error("The archive is unreadable, starting from nothing archived:", error);
    return readArchiveRecord(undefined);
  }
}

function writeStored(record: ArchiveRecord): boolean {
  try {
    appStore().set(STORE_KEY, record);
    return true;
  } catch (error) {
    console.error("The archive could not be persisted:", error);
    return false;
  }
}

function withPullRequest(
  record: ArchiveRecord,
  login: string,
  key: string,
  entry: ArchivedPullRequest | null,
): ArchiveRecord {
  const { [key]: _old, ...rest } = record.pullRequests[login] ?? {};
  return {
    ...record,
    pullRequests: {
      ...record.pullRequests,
      [login]: entry === null ? rest : { ...rest, [key]: entry },
    },
  };
}

export function createArchive(deps: ArchiveDeps): Archive {
  const entryOf = (
    record: ArchiveRecord,
    login: string,
    item: GitHubQueueItem,
  ): ArchivedPullRequest | undefined =>
    record.pullRequests[login.toLowerCase()]?.[pullRequestKey(item.pullRequest)];

  return {
    markQueue: (login, queue) => {
      let record = deps.read();
      const folded = login.toLowerCase();
      const before = record;
      const items = queue.items.map((item) => {
        const entry = entryOf(record, login, item);
        if (entry === undefined) {
          return item;
        }
        if (askedAgainSince(entry, item)) {
          record = withPullRequest(record, folded, pullRequestKey(item.pullRequest), null);
          return item;
        }
        return { ...item, archivedAt: entry.archivedAt };
      });
      if (record !== before) {
        deps.write(record);
      }
      return { ...queue, items };
    },
    pullRequestArchived: (login, item) => {
      const entry = entryOf(deps.read(), login, item);
      return entry !== undefined && !askedAgainSince(entry, item);
    },
    markRecents: async (listing) => {
      const { reviews } = deps.read();
      const marked = await Promise.all(
        listing.reviews.map(async (review) => {
          const entry = reviews[await deps.identify(review.path)];
          return entry === undefined ? review : { ...review, archivedAt: entry.archivedAt };
        }),
      );
      return { ...listing, reviews: marked };
    },
    markBranches: (scan) => {
      const record = deps.read();
      const moved = new Set<string>();
      const branches = scan.branches.map((branch) => {
        const key = localBranchKey(branch.repo, branch.name);
        const entry = record.branches[key];
        if (entry === undefined) {
          return branch;
        }
        if (movedSince(entry, branch)) {
          moved.add(key);
          return branch;
        }
        return { ...branch, archivedAt: entry.archivedAt };
      });
      if (moved.size > 0) {
        const kept = Object.entries(record.branches).filter(([key]) => !moved.has(key));
        deps.write({ ...record, branches: Object.fromEntries(kept) });
      }
      return { ...scan, branches };
    },
    set: async (request, login) => {
      const archivedAt = deps.now().toISOString();
      switch (request.kind) {
        case "pullRequest": {
          const whose = await login();
          if (whose === null) {
            return { ok: false, failure: "notSignedIn" };
          }
          const entry = request.archived ? { archivedAt, request: request.request } : null;
          const next = withPullRequest(
            deps.read(),
            whose.toLowerCase(),
            pullRequestKey(request.pullRequest),
            entry,
          );
          return deps.write(next) ? { ok: true } : { ok: false, failure: "writeFailed" };
        }
        case "review": {
          const identity = await deps.identify(request.path);
          const record = deps.read();
          const { [identity]: _old, ...rest } = record.reviews;
          const reviews = request.archived ? { ...rest, [identity]: { archivedAt } } : rest;
          return deps.write({ ...record, reviews })
            ? { ok: true }
            : { ok: false, failure: "writeFailed" };
        }
        case "branch": {
          const record = deps.read();
          const key = localBranchKey(request.repo, request.branch);
          const { [key]: _old, ...rest } = record.branches;
          const branches = request.archived
            ? { ...rest, [key]: { archivedAt, head: request.head } }
            : rest;
          return deps.write({ ...record, branches })
            ? { ok: true }
            : { ok: false, failure: "writeFailed" };
        }
      }
    },
  };
}

export function storeArchive(): Archive {
  return createArchive({
    read: readStored,
    write: writeStored,
    identify: reviewIdentity,
    now: () => new Date(),
  });
}
