import { BrowserWindow, dialog, type OpenDialogOptions } from "electron";
import { mkdir, realpath } from "node:fs/promises";
import { IpcChannel } from "../../shared/ipc";
import { pullRequestLabel, type PullRequest } from "../../shared/pull-request";
import type {
  PreparedPullRequest,
  PullRequestCloneRequest,
  PullRequestLocateResponse,
  PullRequestPrepareRequest,
  PullRequestResult,
} from "../../shared/pull-request-ipc";
import { registerIpcHandler } from "../ipc-registry";
import { createSshHostResolver, type SshRun } from "../../shared/node/ssh-host";
import { listRecentReviews } from "../review/recent";
import type { ReviewOpenDeps } from "../review/handlers";
import type { GitHubReads } from "../github/handlers";
import { createCancellation, type Track } from "./cancellation";
import { storeCheckouts } from "./checkouts";
import {
  adoptCheckout,
  cloneCheckout,
  cloneQueueKey,
  locateCheckout,
  preparePullRequest,
  readPullRequestHead,
  removePullRequestWorktree,
  type PullRequestDeps,
} from "./flow";
import { createHistoryWriter, type HistoryDeps, type HistoryWriter } from "./history";
import { createKeyedQueue, type Queue } from "./queue";
import { listPullRequestWorktrees, repositoryOf, worktreeLocation } from "./worktrees";

export function pullRequestDeps(reviewDeps: ReviewOpenDeps, ssh: SshRun): PullRequestDeps {
  const worktreesDir = reviewDeps.worktreesDir;
  let root: Promise<string> | null = null;
  return {
    runner: reviewDeps.runner,
    knownRepoPaths: async () => {
      const recent = await listRecentReviews(reviewDeps);
      return [
        ...reviewDeps.store.list().sessions.map((session) => session.source.repo.path),
        ...reviewDeps.relocations.locals(),
        ...recent.reviews.flatMap((review) =>
          review.summary === null ? [] : [review.summary.repoPath],
        ),
      ];
    },
    openRepoPaths: () =>
      reviewDeps.store.list().sessions.map((session) => session.source.repo.path),
    checkouts: storeCheckouts(),
    sshHosts: createSshHostResolver(ssh),
    worktreesRoot: () => {
      root ??= mkdir(worktreesDir, { recursive: true }).then(() => realpath(worktreesDir));
      root.catch(() => {
        root = null;
      });
      return root;
    },
  };
}

export function historyDeps(
  reviewDeps: ReviewOpenDeps,
  historyDir: string,
  github: GitHubReads,
): HistoryDeps {
  let root: Promise<string> | null = null;
  return {
    historyRoot: () => {
      root ??= mkdir(historyDir, { recursive: true }).then(() => realpath(historyDir));
      root.catch(() => {
        root = null;
      });
      return root;
    },
    listReviews: () => listRecentReviews(reviewDeps),
    progress: reviewDeps.progress,
    openReviews: () => reviewDeps.store.list().sessions,
    conversation: github.conversation,
    now: () => new Date(),
  };
}

export function registerPullRequestHistoryHandler(deps: HistoryDeps): HistoryWriter {
  const write = createHistoryWriter(deps);
  registerIpcHandler(IpcChannel.pullRequestHistory, ({ pullRequest }) => write(pullRequest));
  return write;
}

async function settled<T>(
  task: () => Promise<PullRequestResult<T>>,
): Promise<PullRequestResult<T>> {
  try {
    return await task();
  } catch (error) {
    console.error("Review Pull Request failed unexpectedly:", error);
    return { ok: false, failure: { code: "git", failure: { code: "unexpected" } } };
  }
}

async function pickDirectory(options: OpenDialogOptions): Promise<string | null> {
  const owner = BrowserWindow.getFocusedWindow();
  const picked = await (owner === null
    ? dialog.showOpenDialog(options)
    : dialog.showOpenDialog(owner, options));
  const directory = picked.filePaths[0];
  return picked.canceled || directory === undefined ? null : directory;
}

const CANCELED: PullRequestLocateResponse = { ok: true, value: { kind: "canceled" } };

async function locateViaPicker(
  deps: PullRequestDeps,
  pr: PullRequest,
): Promise<PullRequestLocateResponse> {
  const picked = await pickDirectory({
    title: "Locate Repository",
    message: `Choose where ${pullRequestLabel(pr)}'s repository is checked out on this machine.`,
    buttonLabel: "Locate",
    properties: ["openDirectory"],
  });
  return picked === null ? CANCELED : adoptCheckout(deps, pr, picked);
}

async function cloneViaPicker(
  deps: PullRequestDeps,
  { pullRequest: pr, operation }: PullRequestCloneRequest,
  track: Track,
  exclusive: Queue,
): Promise<PullRequestLocateResponse> {
  const picked = await pickDirectory({
    title: "Clone Repository",
    message: `Choose the folder to clone ${pullRequestLabel(pr)}'s repository into.`,
    buttonLabel: "Clone Here",
    properties: ["openDirectory", "createDirectory"],
  });
  return picked === null
    ? CANCELED
    : track(operation, (signal) =>
        exclusive([cloneQueueKey(picked, pr)], () => cloneCheckout(deps, pr, picked, signal)),
      );
}

export type QueuedPrepare = (
  request: PullRequestPrepareRequest,
) => Promise<PullRequestResult<PreparedPullRequest>>;

export function registerPullRequestIpcHandlers(deps: PullRequestDeps): QueuedPrepare {
  const exclusive = createKeyedQueue();
  const { track, cancel } = createCancellation();
  const prepare: QueuedPrepare = (request) =>
    settled(async () => {
      const path = worktreeLocation(await deps.worktreesRoot(), request.pullRequest);
      const repo = await repositoryOf(deps.runner, request.checkout.repoPath);
      const repoKey = `repo:${repo.ok ? repo.value.path : request.checkout.repoPath}`;
      return track(request.operation, (signal) =>
        exclusive([repoKey, `worktree:${path}`], () => preparePullRequest(deps, request, signal)),
      );
    });

  registerIpcHandler(IpcChannel.pullRequestLocate, ({ pullRequest }) =>
    settled(() => locateCheckout(deps, pullRequest)),
  );
  registerIpcHandler(IpcChannel.pullRequestLocateCheckout, ({ pullRequest }) =>
    settled(() => locateViaPicker(deps, pullRequest)),
  );
  registerIpcHandler(IpcChannel.pullRequestClone, (request) =>
    settled(() => cloneViaPicker(deps, request, track, exclusive)),
  );
  registerIpcHandler(IpcChannel.pullRequestPrepare, prepare);
  registerIpcHandler(IpcChannel.pullRequestCancel, ({ operation }) => {
    cancel(operation);
  });
  registerIpcHandler(IpcChannel.pullRequestWorktrees, async () => {
    try {
      return {
        worktrees: await listPullRequestWorktrees(deps.runner, await deps.worktreesRoot()),
      };
    } catch (error) {
      console.error("Pull request worktrees could not be listed:", error);
      return { worktrees: [] };
    }
  });
  registerIpcHandler(IpcChannel.pullRequestRemoveWorktree, ({ path }) =>
    settled(() => exclusive([`worktree:${path}`], () => removePullRequestWorktree(deps, path))),
  );
  registerIpcHandler(IpcChannel.pullRequestHead, ({ repoPath, pullRequest }) =>
    readPullRequestHead(deps.runner, repoPath, pullRequest),
  );
  return prepare;
}
