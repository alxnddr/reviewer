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
import { readUserSettings } from "./settings";
import { setUserSettings } from "./user-settings";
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
  sessionsRepinned: Promise<void>,
  pullRequestDeps: PullRequestDeps,
  github: {
    client: GitHubClient;
    gh: Gh;
    exposedBy: () => readonly ExposingSwitch[];
  },
  historyDir: string,
  agentCommand: AgentCommandHandlers,
): void {
  const { runner: gitRunner, store: sessionStore, progress: progressStore } = reviewDeps;

  registerIpcHandler(IpcChannel.cliStatus, () => cliStatus());

  registerIpcHandler(IpcChannel.cliInstall, () => installCli());

  registerIpcHandler(IpcChannel.editorOpen, (request) =>
    openInEditor(
      {
        findSession: (id) => sessionStore.list().sessions.find((session) => session.id === id),
        editor: () => readUserSettings().editor ?? SETTINGS_DEFAULTS.editor,
      },
      request,
    ),
  );

  const archive = storeArchive();
  registerGitIpcHandlers(gitRunner);
  registerReviewIpcHandlers(reviewDeps, archive);
  const prepare = registerPullRequestIpcHandlers(pullRequestDeps);
  const githubReads = registerGitHubIpcHandlers({
    client: github.client,
    gh: github.gh,
    sessions: () => sessionStore.list().sessions,
    progress: progressStore,
    settings: () => readUserSettings(),
    exposedBy: github.exposedBy,
    archive,
  });
  registerIpcHandler(IpcChannel.archiveSet, (request) => archive.set(request, githubReads.login));
  const writeHistory = registerPullRequestHistoryHandler(
    historyDeps(reviewDeps, historyDir, githubReads),
  );
  const resolved = (): ResolvedSettings =>
    resolveSettings(readUserSettings(), { systemDark: false });
  const confirmedLine = (): string | null => agentCommand.status().command;
  const autoReviewConsent = createAutoReviewConsent({
    store: { read: readAutoReviewConsent, write: writeAutoReviewConsent },
    line: confirmedLine,
    exposed: () => github.exposedBy().length > 0,
    confirm: confirmInDialog,
  });
  autoReviewConsent.followSettings(resolved().autoReview);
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

  registerIpcHandler(IpcChannel.settingsGet, () => readUserSettings());

  registerIpcHandler(IpcChannel.settingsSet, (settings) => {
    setUserSettings(settings);
    autoReviewConsent.followSettings(resolved().autoReview);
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
