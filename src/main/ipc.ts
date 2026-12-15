import { IpcChannel } from "../shared/ipc";
import type { ExposingSwitch } from "../shared/github-posting";
import {
  resolveSettings,
  SETTINGS_DEFAULTS,
  type QueueWatchEvery,
  type ResolvedSettings,
} from "../shared/settings";
import { confirmInDialog, type AgentCommandHandlers } from "./agent-command/handlers";
import type { Archive } from "./archive";
import { cliStatus, installCli } from "./cli-install";
import { registerGitIpcHandlers } from "./git/handlers";
import type { GitHubClient } from "./github/client";
import type { Gh } from "./github/gh/gh";
import { registerGitHubIpcHandlers, type GitHubReads } from "./github/handlers";
import { registerIpcHandler } from "./ipc-registry";
import { openInEditor } from "./open-in-editor";
import { locateCheckout, type PullRequestDeps } from "./pull-request/checkout";
import {
  historyDeps,
  registerPullRequestHistoryHandler,
  registerPullRequestIpcHandlers,
} from "./pull-request/handlers";
import type { HistoryWriter } from "./pull-request/history";
import { createAutoReviewConsent, type AutoReviewConsentHandlers } from "./queue-watch/consent";
import {
  readAutoReviewConsent,
  registerQueueWatch,
  writeAutoReviewConsent,
} from "./queue-watch/handlers";
import type { QueueWatch } from "./queue-watch/watch";
import { registerReviewIpcHandlers, type ReviewOpenDeps } from "./review/handlers";
import { listRecentReviews } from "./review/recent";
import { registerSessionIpcHandlers } from "./session-handlers";
import { readUserSettings } from "./settings";
import { setUserSettings } from "./user-settings";

export type GitHubDeps = {
  client: GitHubClient;
  gh: Gh;
  exposedBy: () => readonly ExposingSwitch[];
};

export type IpcDeps = {
  reviewDeps: ReviewOpenDeps;
  sessionsRepinned: Promise<void>;
  pullRequestDeps: PullRequestDeps;
  github: GitHubDeps;
  historyDir: string;
  agentCommand: AgentCommandHandlers;
  archive: Archive;
};

type QueueWatchWiring = {
  githubReads: GitHubReads;
  consent: AutoReviewConsentHandlers;
  prepare: ReturnType<typeof registerPullRequestIpcHandlers>;
  writeHistory: HistoryWriter;
};

function resolved(): ResolvedSettings {
  return resolveSettings(readUserSettings(), { systemDark: false });
}

function startQueueWatch(deps: IpcDeps, wiring: QueueWatchWiring): QueueWatch {
  const { agentCommand } = deps;
  const queueWatch = registerQueueWatch({
    queue: wiring.githubReads.queue,
    recents: async () => {
      const listed = await listRecentReviews(deps.reviewDeps);
      return listed.unreadable ? null : listed.reviews;
    },
    exposedBy: deps.github.exposedBy,
    autoReview: {
      settings: () => resolved().autoReview,
      ready: () => {
        const status = agentCommand.status();
        return status.command !== null && status.off === null;
      },
      runs: () => agentCommand.runs(),
      line: () => agentCommand.status().command,
      consent: wiring.consent,
      press: {
        locate: (pr) => locateCheckout(deps.pullRequestDeps, pr),
        prepare: wiring.prepare,
        history: wiring.writeHistory,
        template: () => resolved().pullRequestPrompt,
        run: (request) => agentCommand.run(request),
      },
    },
  });
  queueWatch.start(resolved().queueWatch);
  return queueWatch;
}

export function registerIpcHandlers(deps: IpcDeps): void {
  const { reviewDeps, github, archive, agentCommand } = deps;
  const { store: sessionStore, progress: progressStore } = reviewDeps;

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

  registerGitIpcHandlers(reviewDeps.runner);
  registerReviewIpcHandlers(reviewDeps, archive);
  const prepare = registerPullRequestIpcHandlers(deps.pullRequestDeps);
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
    historyDeps(reviewDeps, deps.historyDir, githubReads),
  );
  const consent = createAutoReviewConsent({
    store: { read: readAutoReviewConsent, write: writeAutoReviewConsent },
    line: () => agentCommand.status().command,
    exposed: () => github.exposedBy().length > 0,
    confirm: confirmInDialog,
  });
  consent.followSettings(resolved().autoReview);
  const queueWatch = startQueueWatch(deps, { githubReads, consent, prepare, writeHistory });
  const queueWatchSetting = (): QueueWatchEvery => resolved().queueWatch;

  registerIpcHandler(IpcChannel.settingsGet, () => readUserSettings());
  registerIpcHandler(IpcChannel.settingsSet, (settings) => {
    setUserSettings(settings);
    consent.followSettings(resolved().autoReview);
    queueWatch.configure(queueWatchSetting());
  });

  registerSessionIpcHandlers(sessionStore, progressStore, deps.sessionsRepinned);
}
