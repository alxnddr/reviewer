import { BrowserWindow, dialog, type OpenDialogOptions } from "electron";
import { mkdir, realpath } from "node:fs/promises";
import { IpcChannel } from "../../shared/ipc";
import type { ProjectFoldersChooseResponse } from "../../shared/local-branches-ipc";
import type { Archive } from "../archive";
import { registerIpcHandler } from "../ipc-registry";
import { createKeyedQueue } from "../pull-request/queue";
import { realPath } from "../pull-request/worktrees";
import type { ReviewOpenDeps } from "../review/handlers";
import { listRecentReviews } from "../review/recent";
import type { ProjectFolderMemory } from "./folders";
import { branchLocation } from "./locations";
import { prepareLocalBranch, type LocalBranchDeps } from "./prepare";
import type { LocalBranchScanner } from "./scan";

// The projects folders', the branch scan's and the branch press's IPC rows. The folders are added
// only through main's own dialog here: the window names a folder only to remove one main listed.
// Two prepares of one repository run one after the other, as Review Pull Request…'s do, so two
// presses never race over a worktree or git's locks.

const CHOOSE_OPTIONS: OpenDialogOptions = {
  title: "Choose Projects Folders",
  message: "Reviewer lists your recent branches from the repositories in these folders.",
  buttonLabel: "Choose",
  properties: ["openDirectory", "multiSelections", "createDirectory"],
};

async function chooseFolders(): Promise<string[] | null> {
  const owner = BrowserWindow.getFocusedWindow();
  const picked = await (owner === null
    ? dialog.showOpenDialog(CHOOSE_OPTIONS)
    : dialog.showOpenDialog(owner, CHOOSE_OPTIONS));
  if (picked.canceled || picked.filePaths.length === 0) {
    return null;
  }
  const resolved = await Promise.all(picked.filePaths.map((path) => realPath(path)));
  return resolved.filter((path) => path !== null);
}

/** `dir`, made on first use and resolved; a failed creation is asked again next time. */
function madeAndResolved(dir: string): () => Promise<string> {
  let made: Promise<string> | null = null;
  return () => {
    made ??= mkdir(dir, { recursive: true }).then(() => realpath(dir));
    made.catch(() => {
      made = null;
    });
    return made;
  };
}

export function localBranchDeps(
  reviewDeps: ReviewOpenDeps,
  scanner: LocalBranchScanner,
  historyDir: string,
): LocalBranchDeps {
  return {
    runner: reviewDeps.runner,
    scanner,
    worktreesRoot: madeAndResolved(reviewDeps.worktreesDir),
    history: {
      historyRoot: madeAndResolved(historyDir),
      listReviews: () => listRecentReviews(reviewDeps),
      progress: reviewDeps.progress,
      openReviews: () => reviewDeps.store.list().sessions,
      now: () => new Date(),
    },
  };
}

export function registerLocalBranchesIpcHandlers(
  folders: ProjectFolderMemory,
  scanner: LocalBranchScanner,
  deps: LocalBranchDeps,
  archive: Archive,
): void {
  const exclusive = createKeyedQueue();
  registerIpcHandler(IpcChannel.projectFolders, () => folders.list());
  registerIpcHandler(
    IpcChannel.projectFoldersChoose,
    async (): Promise<ProjectFoldersChooseResponse> => {
      const chosen = await chooseFolders();
      if (chosen === null) {
        return { ok: false, code: "cancelled" };
      }
      scanner.forget();
      return { ok: true, folders: folders.add(chosen) };
    },
  );
  registerIpcHandler(IpcChannel.projectFolderRemove, ({ path }) => {
    scanner.forget();
    return folders.remove(path);
  });
  registerIpcHandler(IpcChannel.localBranches, async ({ force }) =>
    archive.markBranches(await scanner.scan(force)),
  );
  registerIpcHandler(IpcChannel.localPrepare, async ({ repo, branch }) => {
    const worktree = branchLocation(await deps.worktreesRoot(), repo, branch);
    return exclusive([`repo:${repo}`, `worktree:${worktree}`], () =>
      prepareLocalBranch(deps, repo, branch),
    );
  });
}
