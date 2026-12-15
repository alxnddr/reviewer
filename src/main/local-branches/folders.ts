import { ProjectFolders } from "../../shared/local-branches-ipc";
import { appStore } from "../store";

// The projects folders the branch scan walks: one more top-level key in the shared app store,
// owned here as `pull-request/checkouts.ts` owns its key. Not a `Settings` key, for
// `agentCommand`'s reason: Review runs the reader's command in a repository found under these,
// so only main's own dialog adds one (`handlers.ts`), never a value the window writes.

export type ProjectFolderMemory = {
  list: () => ProjectFolders;
  /** Adds the folders not already kept, after the ones that are; answers the new list. */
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
