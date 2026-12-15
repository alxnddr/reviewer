import { pullRequestKey } from "../../../shared/pull-request";
import { usePullRequestStore } from "../stores/pull-request";
import { useSettingsStore } from "../stores/settings";
import { useReviewQueueStore } from "../stores/review-queue";
import { useAgentCommandStore } from "../stores/agent-command";
import {
  commandTargetKey,
  type AgentCommandStatus,
  type CommandRun,
  type CommandRunState,
} from "../../../shared/agent-command-ipc";
import { useGitHubStore } from "../stores/github";
import { useQueueWatchStore } from "../stores/queue-watch";
import { WATCH_MARKED_STATUS, WATCH_QUEUE_SCENES, WATCH_SETTINGS_SCENES } from "./preview-watch";
import {
  PREVIEW_PR,
  seedPullRequestDialog,
  QUEUE_LOGIN,
  commitOf,
  QUEUE_PRS,
  seedQueueScene,
  loadedQueue,
  type PreviewScene,
} from "./preview-fixtures";

export function seedWatchScene(name: string): boolean {
  const settings = WATCH_SETTINGS_SCENES[name];
  if (settings !== undefined) {
    seedQueueScene(loadedQueue());
    useGitHubStore.setState({ status: settings.github });
    useQueueWatchStore.setState({ status: settings.status });
    void useSettingsStore.getState().update({ queueWatch: settings.every });
    useSettingsStore.getState().openDialog("github");
    return true;
  }
  const queue = WATCH_QUEUE_SCENES[name];
  if (queue === undefined) {
    return false;
  }
  switch (queue.kind) {
    case "offer":
      if (queue.command) {
        seedQueueRun(null);
      } else {
        seedQueueScene(loadedQueue());
      }
      useQueueWatchStore.setState({ status: { ...WATCH_MARKED_STATUS, every: "off" } });
      break;
    case "marked":
      seedQueueRun(QUEUE_RUN_SCENES["queue-run-finished"] ?? null);
      void useSettingsStore.getState().update({ queueWatch: "10m" });
      useQueueWatchStore.setState({
        status: WATCH_MARKED_STATUS,
        marked: new Set([pullRequestKey(QUEUE_PRS.asked), pullRequestKey(QUEUE_PRS.moved)]),
      });
      break;
  }
  return true;
}

const COMMAND_LINE = "review-in-herdr {worktree} {prompt_file} {title}";

const COMMAND_SAVED: AgentCommandStatus = {
  command: COMMAND_LINE,
  refused: null,
  check: {
    kind: "found",
    program: "review-in-herdr",
    path: "/Users/lee/.local/bin/review-in-herdr",
    shellMeaning: null,
  },
  shell: { name: "zsh", family: "zsh" },
  off: null,
};

const COMMAND_NONE: AgentCommandStatus = {
  ...COMMAND_SAVED,
  command: null,
  check: { kind: "notChecked" },
};

const COMMAND_SCENES: Readonly<
  Record<string, { status: AgentCommandStatus; draft: string | null }>
> = {
  "settings-command-empty": { status: COMMAND_NONE, draft: null },
  "settings-command-draft": { status: COMMAND_NONE, draft: COMMAND_LINE },
  "settings-command-problems": {
    status: COMMAND_NONE,
    draft: 'review-in-herdr ${worktree} {worktre} "{title}',
  },
  "settings-command-saved-found": { status: COMMAND_SAVED, draft: null },
  "settings-command-not-found": {
    status: {
      ...COMMAND_SAVED,
      check: {
        kind: "notFound",
        program: "review-in-herdr",
        searched: true,
        shellMeaning: null,
        passedOver: null,
      },
    },
    draft: null,
  },
};

function seedCommandSettings(scene: { status: AgentCommandStatus; draft: string | null }): void {
  seedQueueScene(loadedQueue());
  usePullRequestStore.setState({
    worktrees: {
      phase: "loaded",
      rows: [
        {
          path: "/Users/sam/Library/Application Support/Reviewer/worktrees/acme/widget-482",
          pullRequest: PREVIEW_PR,
          checkout: "/Users/sam/code/widget",
          head: commitOf("1"),
          changes: "none",
          branch: null,
          locked: null,
        },
      ],
    },
  });
  useAgentCommandStore.setState({ status: scene.status, draft: null });
  useSettingsStore.getState().openDialog("github");
  const { draft } = scene;
  if (draft !== null) {
    window.setTimeout(() => useAgentCommandStore.getState().setDraft(draft), 200);
  }
}

function commandRun(state: CommandRunState, startedSecondsAgo = 2): CommandRun {
  return {
    target: { kind: "pullRequest", pullRequest: QUEUE_PRS.moved },
    program: "review-in-herdr",
    shell: "/bin/zsh",
    startedAt: new Date(Date.now() - startedSecondsAgo * 1000).toISOString(),
    state,
  };
}

function seedQueueRun(run: CommandRun | null, status: AgentCommandStatus = COMMAND_SAVED): void {
  seedQueueScene(loadedQueue());
  useAgentCommandStore.setState({
    status,
    runs: run === null ? {} : { [commandTargetKey(run.target)]: run },
  });
  if (run !== null) {
    useReviewQueueStore.getState().setOutcome(QUEUE_LOGIN, pullRequestKey(QUEUE_PRS.moved), {
      kind: "prompt",
      prompt: "…",
      onClipboard: false,
      historyNotice: null,
      command: { kind: "started" },
    });
  }
}

const RUN_ENDED = new Date().toISOString();

const QUEUE_RUN_SCENES: Readonly<Record<string, CommandRun | null>> = {
  "queue-run-running": commandRun({ kind: "running" }),
  "queue-run-finished": commandRun({ kind: "exited", code: 0, at: RUN_ENDED, tail: null }),
  "queue-run-failed": commandRun({
    kind: "exited",
    code: 3,
    at: RUN_ENDED,
    tail: 'herdr: no server is listening on /tmp/herdr-501/socket\nStart one with "herdr serve", then try again.',
  }),
};

function settingsCommandEmptyScene(state: string): void {
  const scene = COMMAND_SCENES[state];
  if (scene !== undefined) {
    seedCommandSettings(scene);
  }
}

function queueCommandLineScene(state: string): void {
  seedQueueRun(QUEUE_RUN_SCENES[state] ?? null);
}

function dialogCommandResultScene(): void {
  seedPullRequestDialog("prepared");
  useAgentCommandStore.setState({
    status: COMMAND_SAVED,
    runs: {
      [pullRequestKey(PREVIEW_PR)]: {
        ...commandRun({ kind: "running" }),
        target: { kind: "pullRequest", pullRequest: PREVIEW_PR },
      },
    },
  });
}

export const COMMAND_SCENES_BY_NAME: Readonly<Record<string, PreviewScene>> = {
  "settings-command-empty": settingsCommandEmptyScene,
  "settings-command-draft": settingsCommandEmptyScene,
  "settings-command-problems": settingsCommandEmptyScene,
  "settings-command-saved-found": settingsCommandEmptyScene,
  "settings-command-not-found": settingsCommandEmptyScene,
  "queue-run-running": queueCommandLineScene,
  "queue-run-finished": queueCommandLineScene,
  "queue-run-failed": queueCommandLineScene,
  "dialog-command-result": dialogCommandResultScene,
};
