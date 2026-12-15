import { pickPath } from "../dialogs";
import type { OpenRepoResponse } from "../../shared/git";
import { IpcChannel } from "../../shared/ipc";
import { registerIpcHandler } from "../ipc-registry";
import { getFileContents } from "./file-contents";
import { getCommitLog, getDiff, listBranches, validateRepo } from "./ops";
import type { GitRunner } from "./runner";

async function openRepoViaDialog(runner: GitRunner): Promise<OpenRepoResponse> {
  const directory = await pickPath({ title: "Open Repository", properties: ["openDirectory"] });
  if (directory === null) {
    return { ok: true, value: { kind: "canceled" } };
  }
  const repo = await validateRepo(runner, directory);
  if (!repo.ok) return repo;
  return { ok: true, value: { kind: "opened", repo: repo.value } };
}

export function registerGitIpcHandlers(runner: GitRunner): void {
  registerIpcHandler(IpcChannel.repoOpen, () => openRepoViaDialog(runner));

  registerIpcHandler(IpcChannel.gitBranches, ({ repoPath }) => listBranches(runner, repoPath));

  registerIpcHandler(IpcChannel.gitLog, ({ repoPath, range }) =>
    getCommitLog(runner, repoPath, range),
  );

  registerIpcHandler(IpcChannel.gitDiff, ({ repoPath, selection }) =>
    getDiff(runner, repoPath, selection),
  );

  registerIpcHandler(IpcChannel.gitFileContents, (request) => getFileContents(runner, request));
}
