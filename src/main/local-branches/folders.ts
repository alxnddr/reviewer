import { ProjectFolders } from "../../shared/local-branches-ipc";
import { parsedOr, storedKey } from "../store";

export type ProjectFolderMemory = {
  list: () => ProjectFolders;
  add: (folders: readonly string[]) => ProjectFolders;
  remove: (folder: string) => ProjectFolders;
};

const stored = storedKey("projectFolders", parsedOr(ProjectFolders, []), "Projects folders");

export function storeProjectFolders(): ProjectFolderMemory {
  return {
    list: stored.read,
    add: (folders) => {
      const current = stored.read();
      const next = [...new Set([...current, ...folders])];
      if (next.length !== current.length) {
        stored.write(next);
      }
      return next;
    },
    remove: (folder) => {
      const current = stored.read();
      const next = current.filter((kept) => kept !== folder);
      if (next.length !== current.length) {
        stored.write(next);
      }
      return next;
    },
  };
}
