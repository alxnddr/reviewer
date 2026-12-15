import { vi } from "vitest";
import type { CommitSha } from "../../src/shared/git";
import {
  postableDigest,
  type GitHubPostRecord,
  type ReviewSubmission,
} from "../../src/shared/github-posting";
import {
  githubPullRequestOf,
  samePullRequest,
  type PullRequest,
} from "../../src/shared/pull-request";
import type { Comment } from "../../src/shared/review";
import { NO_PROGRESS } from "../../src/shared/review-progress";
import { Session } from "../../src/shared/session";
import { createGitHubClient, type GitHubAuth } from "../../src/main/github/client";
import { createDiffChecker } from "../../src/main/github/diff-check";
import { AS_GH, SHA_HEAD } from "../../src/main/github/fixtures";
import { createPoster } from "../../src/main/github/posting";
import type { PostedEntries } from "../../src/main/github/posting-context";
import { createPullRequestReader } from "../../src/main/github/rest";
import type { ProgressStore } from "../../src/main/review/progress";
import { fakeGitHub } from "./github-fixture";

const PR = githubPullRequestOf({ owner: "octocat", repo: "Hello-World" }, 1);
export const SESSION_ID = "22222222-2222-4222-8222-222222222222";
export const ARTIFACT = "/reviews/hello.reviewer.json";

export function comment(id: string, overrides: Partial<Comment> = {}): Comment {
  return {
    id,
    file: "README",
    side: "additions",
    startLine: 2,
    endLine: 4,
    body: `Finding ${id}`,
    postable: `Please look at this (${id.slice(0, 4)}).`,
    ...overrides,
  };
}

export const ON = comment("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
export const ALSO = comment("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", { startLine: 5, endLine: 5 });
export const OFF = comment("cccccccc-cccc-4ccc-8ccc-cccccccccccc", { startLine: 9, endLine: 9 });
export const NONE = comment("dddddddd-dddd-4ddd-8ddd-dddddddddddd", { postable: undefined });

export function session(comments: Comment[], reviewPath: string = ARTIFACT): Session {
  return Session.parse({
    id: SESSION_ID,
    source: { kind: "local", repo: { path: "/repo", name: "repo" } },
    head: null,
    commitSelection: null,
    selectedFilePath: null,
    scrollTop: 0,
    comments,
    layers: [],
    reviewOrigin: {
      repo: { path: "/repo", name: "repo" },
      base: "main",
      head: SHA_HEAD,
      patch: null,
      reviewedHead: SHA_HEAD,
      pr: PR,
    },
    reviewPath,
    ...NO_PROGRESS,
  });
}

export const authOf = (signedIn: boolean) => (): Promise<GitHubAuth | null> =>
  Promise.resolve(signedIn ? AS_GH : null);

export type Harness = ReturnType<typeof harness>;

export function harness(
  options: {
    comments?: Comment[];
    github?: ReturnType<typeof fakeGitHub>;
    signedIn?: boolean;
    evidence?: boolean;
    now?: number;
    unreadable?: boolean;
    store?: ProgressStore;
    exposedBy?: string[];
  } = {},
) {
  const github = options.github ?? fakeGitHub();
  const client = createGitHubClient({
    transport: github.fake.transport,
    userAgent: "Reviewer/test",
  });
  const reader = createPullRequestReader(client, { memoMs: 0 });
  let current = session(options.comments ?? [ON, ALSO, OFF, NONE]);
  const records = new Map<string, GitHubPostRecord>();
  const pause = vi.fn((_ms: number) => Promise.resolve());
  const poster = createPoster({
    client,
    authFor: authOf(options.signedIn ?? true),
    readPullRequest: reader,
    indexAt: createDiffChecker(client, reader).indexAt,
    findSession: (id) => (id === current.id ? current : undefined),
    records:
      options.store === undefined
        ? {
            read: (path) =>
              Promise.resolve(
                options.unreadable === true
                  ? { ok: false as const }
                  : { ok: true as const, record: records.get(path) ?? null },
              ),
            write: (path, record) => {
              records.set(path, structuredClone(record));
              return Promise.resolve(true);
            },
            elsewhere: (path, pr, reviewedHead) =>
              Promise.resolve(entriesElsewhere(records, path, pr, reviewedHead)),
          }
        : storeRecords(options.store),
    includeEvidence: () => options.evidence ?? false,
    exposedBy: () => options.exposedBy ?? [],
    pause,
    now: () => options.now ?? Date.UTC(2026, 9, 3),
  });
  return {
    github,
    poster,
    records,
    pause,
    setComments: (comments: Comment[]) => {
      current = session(comments);
    },
    openCopyAt: (reviewPath: string) => {
      current = session(current.comments, reviewPath);
    },
    submit: (comments: Comment[], submitAs: ReviewSubmission, summary = "", acceptHead?: string) =>
      poster.submit({
        sessionId: SESSION_ID,
        comments: comments.map((c) => ({ id: c.id, postable: postableDigest(c.postable ?? "") })),
        submitAs,
        summary,
        ...(acceptHead === undefined ? {} : { acceptHead }),
      }),
    ask: (comments: Comment[], acceptHead?: string) =>
      poster.post({
        sessionId: SESSION_ID,
        comments: comments.map((c) => ({ id: c.id, postable: postableDigest(c.postable ?? "") })),
        ...(acceptHead === undefined ? {} : { acceptHead }),
      }),
  };
}

function storeRecords(store: ProgressStore) {
  return {
    read: (path: string) => store.readPosted(path),
    write: (path: string, record: GitHubPostRecord | null) => store.writePosted(path, record),
    elsewhere: (path: string, pr: PullRequest, reviewedHead: CommitSha) =>
      store.postedElsewhere(path, pr, reviewedHead),
  };
}

function entriesElsewhere(
  records: ReadonlyMap<string, GitHubPostRecord>,
  path: string,
  pr: PullRequest,
  reviewedHead: string,
): PostedEntries {
  const found: PostedEntries = {};
  for (const [other, record] of records) {
    if (
      other !== path &&
      samePullRequest(record.pullRequest, pr) &&
      record.reviewedHead === reviewedHead
    ) {
      for (const [fingerprint, entry] of Object.entries(record.comments)) {
        if (found[fingerprint]?.state !== "submitted") {
          found[fingerprint] = entry;
        }
      }
    }
  }
  return found;
}
