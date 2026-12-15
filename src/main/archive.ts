import {
  askedAgainSince,
  readArchiveRecord,
  type ArchivedPullRequest,
  type ArchiveRecord,
  type ArchiveSetRequest,
  type ArchiveSetResponse,
} from "../shared/archive";
import type { GitHubQueue, GitHubQueueItem } from "../shared/github-ipc";
import { pullRequestKey } from "../shared/pull-request";
import type { RecentReviewsResponse } from "../shared/review-ipc";
import { reviewIdentity } from "./review/guard";
import { appStore } from "./store";

// The reader's archive (`shared/archive.ts`), one more top-level key in the shared app store
// (`store.ts`), owned here the way `repoRelocations` is owned by `review/relocations.ts`. Not a
// `Settings` key: it is what the reader put away, not a preference, and a value the window can
// write as a setting is one anything that gets script into the window can write; here the window
// can only ask for one row at a time.

/** The one key this module owns in the shared app store. */
const STORE_KEY = "archive";

export type Archive = {
  /** `queue` as `login` is told it: each row still archived carries when, and an archived pull
   * request GitHub asked the reader about again since leaves the archive for good. */
  markQueue: (login: string, queue: GitHubQueue) => GitHubQueue;
  /** Whether `login` archived `item`'s pull request and GitHub has not asked them about it since. */
  pullRequestArchived: (login: string, item: GitHubQueueItem) => boolean;
  /** The listing with each archived review marked, by its real path. */
  markRecents: (listing: RecentReviewsResponse) => Promise<RecentReviewsResponse>;
  /** Archive or unarchive one row; a pull request goes in the archive of `login()`. */
  set: (
    request: ArchiveSetRequest,
    login: () => Promise<string | null>,
  ) => Promise<ArchiveSetResponse>;
};

export type ArchiveDeps = {
  read: () => ArchiveRecord;
  write: (record: ArchiveRecord) => boolean;
  /** A review's real path (`reviewIdentity`). */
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

/** `set` of the one key, so the keys other owners hold ride through untouched. */
function writeStored(record: ArchiveRecord): boolean {
  try {
    appStore().set(STORE_KEY, record);
    return true;
  } catch (error) {
    console.error("The archive could not be persisted:", error);
    return false;
  }
}

/** `record` with `login`'s entry for `key` set to `entry`, or removed when it is null. */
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
    set: async (request, login) => {
      const archivedAt = deps.now().toISOString();
      const record = deps.read();
      switch (request.kind) {
        case "pullRequest": {
          const whose = await login();
          if (whose === null) {
            return { ok: false, failure: "notSignedIn" };
          }
          const entry = request.archived ? { archivedAt, request: request.request } : null;
          const next = withPullRequest(
            record,
            whose.toLowerCase(),
            pullRequestKey(request.pullRequest),
            entry,
          );
          return deps.write(next) ? { ok: true } : { ok: false, failure: "writeFailed" };
        }
        case "review": {
          const identity = await deps.identify(request.path);
          const { [identity]: _old, ...rest } = record.reviews;
          const reviews = request.archived ? { ...rest, [identity]: { archivedAt } } : rest;
          return deps.write({ ...record, reviews })
            ? { ok: true }
            : { ok: false, failure: "writeFailed" };
        }
      }
    },
  };
}

/** The app's archive, in the shared app store. */
export function storeArchive(): Archive {
  return createArchive({
    read: readStored,
    write: writeStored,
    identify: reviewIdentity,
    now: () => new Date(),
  });
}
