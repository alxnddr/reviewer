import { BrowserWindow, dialog, type OpenDialogOptions } from "electron";
import { IpcChannel } from "../../shared/ipc";
import type { ProjectFoldersChooseResponse } from "../../shared/local-branches-ipc";
import { registerIpcHandler } from "../ipc-registry";
import { realPath } from "../pull-request/worktrees";
import type { ProjectFolderMemory } from "./folders";
import type { LocalBranchScanner } from "./scan";

// The projects folders' and the branch scan's IPC rows. The folders are added only through
// main's own dialog here: the window names a folder only to remove one main listed.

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

export function registerLocalBranchesIpcHandlers(
  folders: ProjectFolderMemory,
  scanner: LocalBranchScanner,
): void {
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
  registerIpcHandler(IpcChannel.localBranches, ({ force }) => scanner.scan(force));
}
