import { ProjectFolders } from "../../shared/local-branches-ipc";
import { appStore } from "../store";

export type ProjectFolderMemory = {
  list: () => ProjectFolders;
  add: (folders: readonly string[]) => ProjectFolders;
  remove: (folder: string) => ProjectFolders;
};

const STORE_KEY = "projectFolders";

function readFolders(): ProjectFolders {
  try {
    const result = ProjectFolders.safeParse(appStore().get(STORE_KEY));
    return result.success ? result.data : [];
  } catch (error) {
    console.error("Projects folders unreadable, starting from none:", error);
    return [];
  }
}

function writeFolders(folders: ProjectFolders): void {
  try {
    appStore().set(STORE_KEY, folders);
  } catch (error) {
    console.error("Projects folders could not be persisted:", error);
  }
}

export function storeProjectFolders(): ProjectFolderMemory {
  return {
    list: readFolders,
    add: (folders) => {
      const current = readFolders();
      const next = [...new Set([...current, ...folders])];
      if (next.length !== current.length) {
        writeFolders(next);
      }
      return next;
    },
    remove: (folder) => {
      const current = readFolders();
      const next = current.filter((kept) => kept !== folder);
      if (next.length !== current.length) {
        writeFolders(next);
      }
      return next;
    },
  };
}
