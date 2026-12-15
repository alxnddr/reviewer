import type { OpenDialogOptions } from "electron";
import { IpcChannel } from "../../shared/ipc";
import type { ProjectFoldersChooseResponse } from "../../shared/local-branches-ipc";
import type { Archive } from "../archive";
import { registerIpcHandler } from "../ipc-registry";
import { createKeyedQueue } from "../pull-request/queue";
import { pickPaths } from "../dialogs";
import { madeAndResolved, realPath } from "../paths";
import type { ReviewOpenDeps } from "../review/handlers";
import { listRecentReviews } from "../review/recent";
import type { ProjectFolderMemory } from "./folders";
import { branchLocation } from "./locations";
import { prepareLocalBranch, type LocalBranchDeps } from "./prepare";
import type { LocalBranchScanner } from "./scan";

const CHOOSE_OPTIONS: OpenDialogOptions = {
  title: "Choose Projects Folders",
  message: "Reviewer lists your recent branches from the repositories in these folders.",
  buttonLabel: "Choose",
  properties: ["openDirectory", "multiSelections", "createDirectory"],
};

async function chooseFolders(): Promise<string[] | null> {
  const picked = await pickPaths(CHOOSE_OPTIONS);
  if (picked === null) {
    return null;
  }
  const resolved = await Promise.all(picked.map((path) => realPath(path)));
  return resolved.filter((path) => path !== null);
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
