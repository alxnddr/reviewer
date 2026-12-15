import { IpcChannel } from "../shared/ipc";
import { withStoredPin } from "../shared/session";
import { storeArchive } from "./archive";
import { cliStatus, installCli } from "./cli-install";
import { registerGitIpcHandlers } from "./git/handlers";
import type { GitHubClient } from "./github/client";
import type { Gh } from "./github/gh/gh";
import type { ExposingSwitch } from "../shared/github-posting";
import { registerGitHubIpcHandlers } from "./github/handlers";
import { registerIpcHandler } from "./ipc-registry";
import { openInEditor } from "./open-in-editor";
import type { PullRequestDeps } from "./pull-request/flow";
import {
  historyDeps,
  registerPullRequestHistoryHandler,
  registerPullRequestIpcHandlers,
} from "./pull-request/handlers";
import { createAutoReviewConsent } from "./queue-watch/consent";
import {
  readAutoReviewConsent,
  registerQueueWatch,
  writeAutoReviewConsent,
} from "./queue-watch/handlers";
import { listRecentReviews } from "./review/recent";
import { registerReviewIpcHandlers, type ReviewOpenDeps } from "./review/handlers";
import { registerReviewSaveHandlers } from "./review/save";
import { getUserSettings, setUserSettings } from "./user-settings";
import {
  resolveSettings,
  SETTINGS_DEFAULTS,
  type QueueWatchEvery,
  type ResolvedSettings,
} from "../shared/settings";
import { confirmInDialog, type AgentCommandHandlers } from "./agent-command/handlers";
import { locateCheckout } from "./pull-request/flow";

export function registerIpcHandlers(
  reviewDeps: ReviewOpenDeps,
  /** Settles once restored reviews are re-pinned (`review/source.ts`). `sessions:list` answers
   * after it, so the renderer never hydrates a pin that is about to change underneath it. */
  sessionsRepinned: Promise<void>,
  pullRequestDeps: PullRequestDeps,
  github: {
    client: GitHubClient;
    gh: Gh;
    exposedBy: () => readonly ExposingSwitch[];
  },
  /** Where pull request histories are written: `<userData>/history` (`pull-request/history.ts`). */
  historyDir: string,
  /** The reader's command (`agent-command/handlers.ts`), which Review automatically runs as a
   * press does. */
  agentCommand: AgentCommandHandlers,
): void {
  const { runner: gitRunner, store: sessionStore, progress: progressStore } = reviewDeps;

  registerIpcHandler(IpcChannel.cliStatus, () => cliStatus());

  registerIpcHandler(IpcChannel.cliInstall, () => installCli());

  registerIpcHandler(IpcChannel.editorOpen, (request) =>
    openInEditor(
      {
        findSession: (id) => sessionStore.list().sessions.find((session) => session.id === id),
        // Resolved the way the renderer resolves it, so main and the dialog agree on what "no
        // editor" is: the absent key, not only an explicit `none`.
        editor: () => getUserSettings().editor ?? SETTINGS_DEFAULTS.editor,
      },
      request,
    ),
  );

  // What the reader put away (`archive.ts`): the queue's rows and the reviews listing are marked
  // with it on their way to the window, and main's background check skips what is archived.
  const archive = storeArchive();
  registerGitIpcHandlers(gitRunner);
  registerReviewIpcHandlers(reviewDeps, archive);
  registerReviewSaveHandlers();
  const prepare = registerPullRequestIpcHandlers(pullRequestDeps);
  const githubReads = registerGitHubIpcHandlers({
    client: github.client,
    gh: github.gh,
    sessions: () => sessionStore.list().sessions,
    progress: progressStore,
    settings: () => getUserSettings(),
    exposedBy: github.exposedBy,
    archive,
  });
  registerIpcHandler(IpcChannel.archiveSet, (request) => archive.set(request, githubReads.login));
  const writeHistory = registerPullRequestHistoryHandler(
    historyDeps(reviewDeps, historyDir, githubReads),
  );
  // `systemDark` decides only the theme, which is not read here.
  const resolved = (): ResolvedSettings =>
    resolveSettings(getUserSettings(), { systemDark: false });
  const confirmedLine = (): string | null => agentCommand.status().command;
  const autoReviewConsent = createAutoReviewConsent({
    store: { read: readAutoReviewConsent, write: writeAutoReviewConsent },
    line: confirmedLine,
    exposed: () => github.exposedBy().length > 0,
    confirm: confirmInDialog,
  });
  autoReviewConsent.followSettings(resolved().autoReview);
  // Main's background check of the review queue (`queue-watch/`): the queue through the reader
  // the GitHub rows use, joined with the reviews made here as the start screen joins them.
  const queueWatch = registerQueueWatch({
    queue: githubReads.queue,
    recents: async () => {
      const listed = await listRecentReviews(reviewDeps);
      return listed.unreadable ? null : listed.reviews;
    },
    exposedBy: github.exposedBy,
    autoReview: {
      settings: () => resolved().autoReview,
      ready: () => {
        const status = agentCommand.status();
        return status.command !== null && status.off === null;
      },
      runs: () => agentCommand.runs(),
      line: confirmedLine,
      consent: autoReviewConsent,
      press: {
        locate: (pr) => locateCheckout(pullRequestDeps, pr),
        prepare,
        history: writeHistory,
        template: () => resolved().pullRequestPrompt,
        run: (request) => agentCommand.run(request),
      },
    },
  });
  const queueWatchSetting = (): QueueWatchEvery => resolved().queueWatch;
  queueWatch.start(queueWatchSetting());

  registerIpcHandler(IpcChannel.settingsGet, () => getUserSettings());

  registerIpcHandler(IpcChannel.settingsSet, (settings) => {
    setUserSettings(settings);
    autoReviewConsent.followSettings(resolved().autoReview);
    // The background check follows its setting at once: off stops it, on checks now.
    queueWatch.configure(queueWatchSetting());
  });

  registerIpcHandler(IpcChannel.sessionsList, async () => {
    await sessionsRepinned;
    return sessionStore.list();
  });

  registerIpcHandler(IpcChannel.sessionsCreate, (request) => sessionStore.create(request.source));

  registerIpcHandler(IpcChannel.sessionsUpdate, (incoming) => {
    const session = withStoredPin(
      incoming,
      sessionStore.list().sessions.find((stored) => stored.id === incoming.id),
    );
    sessionStore.update(session);
    // The session is authoritative while its tab is open; the artifact's record is a mirror
    // of it, so it is refreshed from the same debounced write-back rather than on a channel
    // of its own — one message, one truth, and no way for the two to disagree about what
    // was read. Only review sessions have somewhere to mirror *to*; a plain repo session's
    // progress lives in the session and nowhere else. The store skips writes that did not
    // move the marks, so a scroll costs nothing here.
    if (session.reviewPath !== null) {
      void progressStore.write(session.reviewPath, {
        readFiles: session.readFiles,
        collapsedFiles: session.collapsedFiles,
        foldsSeeded: session.foldsSeeded,
        readTotal: session.readTotal,
        resolvedComments: session.resolvedComments,
      });
    }
  });

  registerIpcHandler(IpcChannel.sessionsDelete, (request) => {
    sessionStore.delete(request.id);
  });

  registerIpcHandler(IpcChannel.sessionsSetActive, (request) => {
    sessionStore.setActive(request.id);
  });

  registerIpcHandler(IpcChannel.sessionsReorder, (request) => {
    sessionStore.reorder(request.ids);
  });
}
