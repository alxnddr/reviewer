import * as z from "zod";
import { RepoPath } from "../../shared/git";
import { appStore } from "../store";

export type RepoRelocations = {
  get: (authored: string) => string | null;
  locals: () => string[];
  remember: (authored: string, local: string) => void;
  forget: (authored: string) => void;
};

const STORE_KEY = "repoRelocations";

const Relocations = z.record(z.string(), RepoPath);
type Relocations = z.infer<typeof Relocations>;

function readRelocations(): Relocations {
  try {
    const result = Relocations.safeParse(appStore().get(STORE_KEY));
    return result.success ? result.data : {};
  } catch (error) {
    console.error("Repository relocations unreadable, starting from none:", error);
    return {};
  }
}

function writeRelocations(relocations: Relocations): void {
  try {
    appStore().set(STORE_KEY, relocations);
  } catch (error) {
    console.error("Repository relocations could not be persisted:", error);
  }
}

export function storeRelocations(): RepoRelocations {
  return {
    get: (authored) => readRelocations()[authored] ?? null,
    locals: () => Object.values(readRelocations()),
    remember: (authored, local) => {
      const current = readRelocations();
      if (current[authored] !== local) {
        writeRelocations({ ...current, [authored]: local });
      }
    },
    forget: (authored) => {
      const current = readRelocations();
      if (current[authored] !== undefined) {
        writeRelocations(
          Object.fromEntries(Object.entries(current).filter(([key]) => key !== authored)),
        );
      }
    },
  };
}
