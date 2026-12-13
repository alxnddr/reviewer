import { app, BrowserWindow, clipboard, dialog, type OpenDialogOptions } from "electron";
import { IpcChannel, IpcEvent } from "../../shared/ipc";
import type { GitHubInboxResponse, GitHubResult } from "../../shared/github-ipc";
import type { ExposingSwitch, GitHubPostAnswer } from "../../shared/github-posting";
import { resolveSettings, type Settings } from "../../shared/settings";
import type { Session } from "../../shared/session";
import { registerIpcHandler } from "../ipc-registry";
import type { ProgressStore } from "../review/progress";
import type { GitHubClient } from "./client";
import { createGitHubConnection } from "./connection";
import { acceptToken, createCredentialVault } from "./credentials";
import { createDiffChecker } from "./diff-check";
import { checkChosenGh, type ChosenGhStore } from "./gh/chosen-gh";
import type { Gh } from "./gh/gh";
import { createPoster } from "./posting";
import { createPullRequestReader, getComparison, listReviewRequests, wireInfo } from "./rest";
import { answerActivity, createActivityReader } from "./activity";
import { answerQueue, createQueueReader, type QueueReads } from "./queue";
import { readConversation } from "./conversation";
import type { ConversationRead } from "../../shared/pull-request-history";
import type { PullRequest } from "../../shared/pull-request";

// The GitHub rows of the IPC table. Everything that decides anything is in `client.ts`,
// `rest.ts`, `diff-check.ts`, `credentials.ts`, `posting.ts`, `activity.ts`, `queue.ts` and
// `conversation.ts`, which run without Electron; this file only binds them to their channels and
// to Electron — the registry has already checked the sender and parsed the request, and parses
// the answer on the way out.
//
// **Who each call is made as is `connection.ts`'s to say**, and nothing here reads the vault or
// gh for itself. The inbox asks as the reader through their `gh` when it is signed in, and is
// otherwise anonymous even with a pasted token — or not asked at all, with no username either
// (`noLogin`): a token makes `@me` resolve, but the reader's
// login is already in Settings, and a fine-grained token covers one owner — searching with it
// would quietly narrow the inbox to that owner's repositories (fine-grained tokens see only what
// they were granted) for no gain the username does not already give. B4's diff check and B3's
// lookup use the credential for the pull request's owner when there is one: that is what reaches
// a private repository; so does the compare of a reviewed commit with the head now. The review
// queue is asked only as the reader's `gh`, for the inbox's reason and because it is GraphQL,
// which answers nobody anonymously.
//
// **Two reads are handed out rather than bound to a channel**: a pull request's conversation, for
// the history file (`main/pull-request/history.ts`), which `pr:history` writes, asked as `authFor`
// names, like the activity; and the review queue, for main's background check
// (`main/queue-watch/`), asked through the same reader and memo as `github:review-queue`, so a
// check and the window's ask a moment later are one request, and only as `queueAsk` says. The
// connection stays here: nothing outside this directory decides who a GitHub call is made as.

/** An unexpected throw — a bug, not an answer GitHub gave — as a typed failure, so no rejected
 * promise crosses the bridge. The log line names the channel and the error, and nothing a
 * request carried: the rule `client.ts` sets for credentials holds here too. */
async function settled<
  Answer extends GitHubResult<unknown> | GitHubPostAnswer<unknown> | GitHubInboxResponse,
>(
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
  /** Where the gh the reader picked is kept (`main/settings.ts`), the one store `gh.ts` reads it
   * from too. */
  chosenGh: ChosenGhStore;
  /** The switches that expose this run (`exposure.ts`), read once in `index.ts`, which hands the
   * same function to the reader's command. */
  exposedBy: () => readonly ExposingSwitch[];
};

/** What the GitHub boundary lends the rest of main: reads made under its connection. */
export type GitHubReads = {
  /** A pull request's conversation, asked as the owner's credential, or why it was not. */
  conversation: (pr: PullRequest) => Promise<ConversationRead>;
  /** The review queue, for main's background check. */
  queue: QueueReads;
};

export function registerGitHubIpcHandlers(deps: GitHubHandlerDeps): GitHubReads {
  const { client } = deps;
  // One pull request reader for the dialog's lookup, the diff check and posting, so they share
  // its short memo (`rest.ts`'s `createPullRequestReader` says why) — keyed by who asked.
  const readPullRequest = createPullRequestReader(client);
  const checker = createDiffChecker(client, readPullRequest);
  // The tokens, in memory until quit (`credentials.ts`).
  const vault = createCredentialVault();
  const { exposedBy } = deps;
  const resolved = (): ReturnType<typeof resolveSettings> =>
    // `systemDark` decides only the theme, which nothing here reads.
    resolveSettings(deps.settings(), { systemDark: false });
  const connection = createGitHubConnection({
    vault,
    gh: deps.gh,
    useGh: () => resolved().useGh,
    chosenGh: () => deps.chosenGh.read(),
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
    credentials: { authFor: connection.authFor, expired: vault.expired },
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
  registerIpcHandler(IpcChannel.githubInbox, ({ login }) =>
    settled(IpcChannel.githubInbox, async () => {
      const ask = await connection.inboxAsk(login);
      switch (ask.kind) {
        case "me":
          return listReviewRequests(client, "@me", ask.auth);
        case "login":
          return listReviewRequests(client, ask.login);
        case "nobody":
          return { ok: false, failure: { code: "noLogin" } } as const;
      }
    }),
  );
  registerIpcHandler(IpcChannel.githubPullRequest, ({ pullRequest, fresh }) =>
    settled(IpcChannel.githubPullRequest, async () => {
      const auth = await connection.authFor(pullRequest.owner);
      const read = await readPullRequest(pullRequest, {
        ...(auth === null ? {} : { auth }),
        ...(fresh === true ? { fresh } : {}),
      });
      return read.ok ? { ok: true, value: wireInfo(read.value) } : read;
    }),
  );
  registerIpcHandler(IpcChannel.githubCompare, ({ pullRequest, base, head }) =>
    settled(IpcChannel.githubCompare, async () =>
      getComparison(
        client,
        pullRequest,
        base,
        head,
        (await connection.authFor(pullRequest.owner)) ?? undefined,
      ),
    ),
  );
  registerIpcHandler(IpcChannel.githubCheckDiff, (request) =>
    settled(IpcChannel.githubCheckDiff, async () =>
      checker.check(request, (await connection.authFor(request.pullRequest.owner)) ?? undefined),
    ),
  );

  // `acceptToken` answers every outcome, a throw included, without logging the token.
  registerIpcHandler(IpcChannel.githubSetToken, ({ token, owner }) =>
    acceptToken({ client, vault, clipboard, exposedBy }, token, owner),
  );
  registerIpcHandler(IpcChannel.githubStatus, () => connection.status());
  registerIpcHandler(IpcChannel.githubForgetToken, ({ owner }) => {
    vault.forget(owner);
    return connection.status();
  });
  registerIpcHandler(IpcChannel.githubCheckGh, () => connection.recheck());
  // Which gh to run: picked in main's own dialog, never named by the window (`gh/chosen-gh.ts`
  // says why), checked before it is kept, and gh detected again under the new choice.
  registerIpcHandler(IpcChannel.githubChooseGh, async () => {
    const options: OpenDialogOptions = {
      title: "Choose gh",
      buttonLabel: "Choose",
      properties: ["openFile", "treatPackageAsDirectory"],
    };
    const owner = BrowserWindow.getFocusedWindow();
    const picked =
      owner === null
        ? await dialog.showOpenDialog(options)
        : await dialog.showOpenDialog(owner, options);
    const [path] = picked.filePaths;
    if (picked.canceled || path === undefined) {
      return { ok: true, status: await connection.status() };
    }
    const check = await checkChosenGh(path, app.getPath("userData"));
    if (!check.ok) {
      return { ok: false, refused: check.refused, status: await connection.status() };
    }
    deps.chosenGh.write(path);
    deps.gh.forget();
    return { ok: true, status: await connection.status() };
  });
  registerIpcHandler(IpcChannel.githubResetGh, () => {
    deps.chosenGh.write(null);
    deps.gh.forget();
    return connection.status();
  });
  registerIpcHandler(IpcChannel.githubPostComments, (request) =>
    settled(IpcChannel.githubPostComments, () => poster.post(request)),
  );
  registerIpcHandler(IpcChannel.githubPosted, ({ sessionId }) =>
    settled(IpcChannel.githubPosted, () => poster.posted(sessionId)),
  );
  registerIpcHandler(IpcChannel.githubDeletePendingComment, (request) =>
    settled(IpcChannel.githubDeletePendingComment, () => poster.remove(request)),
  );
  // Only with a credential: with none, `noToken` and no request (`activity.ts`).
  const readActivity = createActivityReader(client);
  registerIpcHandler(IpcChannel.githubPullRequestActivity, (request) =>
    settled(IpcChannel.githubPullRequestActivity, () =>
      answerActivity(request, connection.authFor, readActivity),
    ),
  );
  // Only as the reader's gh: with none ready, `noToken` and no request (`queue.ts`).
  const queue = createQueueReader(client);
  registerIpcHandler(IpcChannel.githubReviewQueue, (request) =>
    settled(IpcChannel.githubReviewQueue, () =>
      answerQueue(request, connection.queueAsk, queue.read),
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
          case "me":
            return {
              kind: "asked",
              login: asked.login,
              answer: await queue.read(
                { auth: asked.auth, login: asked.login },
                fresh ? { fresh } : {},
              ),
            };
        }
      },
      // The key `queueAsk` reads under: the login's own gh sign-in.
      peek: (login) => queue.peek({ auth: { kind: "gh", login }, login }),
    },
  };
}
