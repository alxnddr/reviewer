import { BrowserWindow } from "electron";
import { IpcChannel, IpcEvent } from "../../shared/ipc";
import type { GitHubResult } from "../../shared/github-ipc";
import type { ExposingSwitch, GitHubPostAnswer } from "../../shared/github-posting";
import { resolveSettings, type Settings } from "../../shared/settings";
import type { Session } from "../../shared/session";
import { splitArchived } from "../../shared/archive";
import type { GitHubQueue } from "../../shared/github-ipc";
import type { Archive } from "../archive";
import { registerIpcHandler } from "../ipc-registry";
import type { ProgressStore } from "../review/progress";
import type { GitHubClient } from "./client";
import type { GitHubAuth } from "./client";
import { createGitHubConnection } from "./connection";
import { createDiffChecker } from "./diff-check";
import type { Gh } from "./gh/gh";
import { createPoster } from "./posting";
import { createPullRequestReader, getComparison, wireInfo } from "./rest";
import { answerActivity, createActivityReader } from "./activity";
import { answerQueue, createQueueReader, type QueueReader, type QueueReads } from "./queue";
import { readConversation } from "./conversation";
import type { ConversationRead } from "../../shared/pull-request-history";
import type { PullRequest } from "../../shared/pull-request";

// The GitHub rows of the IPC table. Everything that decides anything is in `client.ts`,
// `rest.ts`, `diff-check.ts`, `posting.ts`, `activity.ts`, `queue.ts` and `conversation.ts`, which
// run without Electron; this file only binds them to their channels and to Electron — the
// registry has already checked the sender and parsed the request, and parses the answer on the
// way out. Who each call is made as is `connection.ts`'s to say: the reader's `gh`, or nobody
// (`noToken`, and no request).
//
// **Two reads are handed out rather than bound to a channel**: a pull request's conversation, for
// the history file (`main/pull-request/history.ts`), which `pr:history` writes; and the review
// queue, for main's background check
// (`main/queue-watch/`), asked through the same reader and memo as `github:review-queue`, so a
// check and the window's ask a moment later are one request, and only as `queueAsk` says. The
// connection stays here: nothing outside this directory decides who a GitHub call is made as.

/** An unexpected throw — a bug, not an answer GitHub gave — as a typed failure, so no rejected
 * promise crosses the bridge. The log line names the channel and the error, and nothing a
 * request carried: the rule `client.ts` sets for credentials holds here too. */
async function settled<Answer extends GitHubResult<unknown> | GitHubPostAnswer<unknown>>(
  channel: string,
  task: () => Promise<Answer>,
): Promise<Answer | { ok: false; failure: { code: "unexpected" } }> {
  try {
    return await task();
  } catch (error) {
    console.error(`${channel} failed unexpectedly:`, error);
    return { ok: false, failure: { code: "unexpected" } };
  }
}

export type GitHubHandlerDeps = {
  client: GitHubClient;
  /** The reader's `gh` (`gh/gh.ts`), made in `index.ts` so quit can stop what it runs. */
  gh: Gh;
  /** The sessions main persists — what posting reads every body from. */
  sessions: () => readonly Session[];
  progress: ProgressStore;
  /** The reader's stored settings, read at the moment they matter. */
  settings: () => Settings;
  /** The switches that expose this run (`exposure.ts`), read once in `index.ts`, which hands the
   * same function to the reader's command. */
  exposedBy: () => readonly ExposingSwitch[];
  /** What the reader archived: the queue's rows are marked with it on their way out. */
  archive: Archive;
};

/** What the GitHub boundary lends the rest of main: reads made under its connection. */
export type GitHubReads = {
  /** A pull request's conversation, asked as the owner's credential, or why it was not. */
  conversation: (pr: PullRequest) => Promise<ConversationRead>;
  /** The review queue, for main's background check, less what the reader archived. */
  queue: QueueReads;
  /** The login the reader's `gh` is signed in as, or null when it is not ready. */
  login: () => Promise<string | null>;
};

/** `queue` without the rows the reader archived. */
function unarchived(queue: GitHubQueue): GitHubQueue {
  return { ...queue, items: splitArchived(queue.items).shown };
}

export function registerGitHubIpcHandlers(deps: GitHubHandlerDeps): GitHubReads {
  const { client } = deps;
  // One pull request reader for the dialog's lookup, the diff check and posting, so they share
  // its short memo (`rest.ts`'s `createPullRequestReader` says why) — keyed by who asked.
  const readPullRequest = createPullRequestReader(client);
  const checker = createDiffChecker(client, readPullRequest);
  const { exposedBy } = deps;
  const resolved = (): ReturnType<typeof resolveSettings> =>
    // `systemDark` decides only the theme, which nothing here reads.
    resolveSettings(deps.settings(), { systemDark: false });
  const connection = createGitHubConnection({
    gh: deps.gh,
    exposedBy,
    // To every window of the app's own, and with nothing but the channel: each asks again over
    // `github:status`, the one row that answers the status (`connection.ts` says when this fires).
    changed: () => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcEvent.githubConnectionChanged);
      }
    },
  });
  const poster = createPoster({
    client,
    authFor: connection.authFor,
    readPullRequest,
    indexAt: checker.indexAt,
    findSession: (id) => deps.sessions().find((session) => session.id === id),
    records: {
      read: (path) => deps.progress.readPosted(path),
      write: (path, record) => deps.progress.writePosted(path, record),
      elsewhere: (path, pr, reviewedHead) => deps.progress.postedElsewhere(path, pr, reviewedHead),
    },
    includeEvidence: () => resolved().postableIncludesEvidence,
    exposedBy,
  });
  /** `ask` as the reader's gh, or `noToken` without a request when there is none. */
  const asReader = async <Value>(
    ask: (auth: GitHubAuth) => Promise<GitHubResult<Value>>,
  ): Promise<GitHubResult<Value>> => {
    const auth = await connection.authFor();
    return auth === null ? { ok: false, failure: { code: "noToken" } } : ask(auth);
  };
  registerIpcHandler(IpcChannel.githubPullRequest, ({ pullRequest, fresh }) =>
    settled(IpcChannel.githubPullRequest, () =>
      asReader(async (auth) => {
        const read = await readPullRequest(pullRequest, {
          auth,
          ...(fresh === true ? { fresh } : {}),
        });
        return read.ok ? { ok: true, value: wireInfo(read.value) } : read;
      }),
    ),
  );
  registerIpcHandler(IpcChannel.githubCompare, ({ pullRequest, base, head }) =>
    settled(IpcChannel.githubCompare, () =>
      asReader((auth) => getComparison(client, pullRequest, base, head, auth)),
    ),
  );
  registerIpcHandler(IpcChannel.githubCheckDiff, (request) =>
    settled(IpcChannel.githubCheckDiff, () => asReader((auth) => checker.check(request, auth))),
  );
  registerIpcHandler(IpcChannel.githubStatus, () => connection.status());
  registerIpcHandler(IpcChannel.githubPostComments, (request) =>
    settled(IpcChannel.githubPostComments, () => poster.post(request)),
  );
  registerIpcHandler(IpcChannel.githubSubmitReview, (request) =>
    settled(IpcChannel.githubSubmitReview, () => poster.submit(request)),
  );
  registerIpcHandler(IpcChannel.githubPosted, ({ sessionId }) =>
    settled(IpcChannel.githubPosted, () => poster.posted(sessionId)),
  );
  registerIpcHandler(IpcChannel.githubDeletePendingComment, (request) =>
    settled(IpcChannel.githubDeletePendingComment, () => poster.remove(request)),
  );
  const readActivity = createActivityReader(client);
  registerIpcHandler(IpcChannel.githubPullRequestActivity, (request) =>
    settled(IpcChannel.githubPullRequestActivity, () =>
      answerActivity(request, connection.authFor, readActivity),
    ),
  );
  const queue = createQueueReader(client);
  const { archive } = deps;
  const readMarked: QueueReader = async (ask, how) => {
    const answer = await queue.read(ask, how);
    return answer.ok ? { ok: true, value: archive.markQueue(ask.login, answer.value) } : answer;
  };
  registerIpcHandler(IpcChannel.githubReviewQueue, (request) =>
    settled(IpcChannel.githubReviewQueue, () =>
      answerQueue(request, connection.queueAsk, readMarked),
    ),
  );
  return {
    conversation: (pr) => readConversation(client, connection.authFor, pr, Date.now()),
    queue: {
      ask: async (fresh) => {
        const asked = await connection.queueAsk();
        switch (asked.kind) {
          case "nobody":
            return { kind: "nobody" };
          case "me": {
            const answer = await readMarked(
              { auth: asked.auth, login: asked.login },
              fresh ? { fresh } : {},
            );
            return {
              kind: "asked",
              login: asked.login,
              answer: answer.ok ? { ok: true, value: unarchived(answer.value) } : answer,
            };
          }
        }
      },
      // The key `queueAsk` reads under: the login's own gh sign-in.
      peek: (login) => {
        const seen = queue.peek({ auth: { kind: "gh", login }, login });
        return seen === null
          ? null
          : { ...seen, queue: unarchived(archive.markQueue(login, seen.queue)) };
      },
    },
    login: async () => {
      const asked = await connection.queueAsk();
      return asked.kind === "me" ? asked.login : null;
    },
  };
}
