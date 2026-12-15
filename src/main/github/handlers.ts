import { BrowserWindow } from "electron";
import { IpcChannel, IpcEvent } from "../../shared/ipc";
import type { ExposingSwitch, GitHubPostAnswer } from "../../shared/github-posting";
import { resolveSettings, type Settings } from "../../shared/settings";
import type { Session } from "../../shared/session";
import { splitArchived } from "../../shared/archive";
import type { GitHubQueue, GitHubResult } from "../../shared/github-ipc";
import type { Archive } from "../archive";
import { registerIpcHandler } from "../ipc-registry";
import type { ProgressStore } from "../review/progress";
import type { GitHubAuth, GitHubClient } from "./client";
import { createGitHubConnection, type GitHubConnection } from "./connection";
import { createDiffChecker } from "./diff-check";
import type { Gh } from "./gh/gh";
import { createPoster } from "./posting";
import { createPullRequestReader, getComparison, wireInfo } from "./rest";
import { answerActivity, createActivityReader } from "./activity";
import {
  answerQueue,
  createQueueReader,
  type QueueReader,
  type QueueReaders,
  type QueueReads,
} from "./queue";
import { readConversation } from "./conversation";
import type { ConversationRead } from "../../shared/history-conversation";
import type { PullRequest } from "../../shared/pull-request";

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
  gh: Gh;
  sessions: () => readonly Session[];
  progress: ProgressStore;
  settings: () => Settings;
  exposedBy: () => readonly ExposingSwitch[];
  archive: Archive;
};

export type GitHubReads = {
  conversation: (pr: PullRequest) => Promise<ConversationRead>;
  queue: QueueReads;
  login: () => Promise<string | null>;
};

function unarchived(queue: GitHubQueue): GitHubQueue {
  return { ...queue, items: splitArchived(queue.items).shown };
}

type QueueParts = { queue: QueueReaders; readMarked: QueueReader; archive: Archive };

function queueReads(connection: GitHubConnection, parts: QueueParts): QueueReads {
  const { queue, readMarked, archive } = parts;
  return {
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
    peek: (login) => {
      const seen = queue.peek({ auth: { kind: "gh", login }, login });
      return seen === null
        ? null
        : { ...seen, queue: unarchived(archive.markQueue(login, seen.queue)) };
    },
  };
}

export function registerGitHubIpcHandlers(deps: GitHubHandlerDeps): GitHubReads {
  const { client } = deps;
  const readPullRequest = createPullRequestReader(client);
  const checker = createDiffChecker(client, readPullRequest);
  const { exposedBy } = deps;
  const resolved = (): ReturnType<typeof resolveSettings> =>
    resolveSettings(deps.settings(), { systemDark: false });
  const connection = createGitHubConnection({
    gh: deps.gh,
    exposedBy,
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
      asReader((auth) =>
        getComparison(client, { pr: pullRequest, baseSha: base, headSha: head }, auth),
      ),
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
    queue: queueReads(connection, { queue, readMarked, archive }),
    login: async () => {
      const asked = await connection.queueAsk();
      return asked.kind === "me" ? asked.login : null;
    },
  };
}
