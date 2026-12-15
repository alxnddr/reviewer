import * as z from "zod";
import { RepoPath } from "../../shared/git";
import { parsedOr, storedKey } from "../store";

export type RepoRelocations = {
  get: (authored: string) => string | null;
  locals: () => string[];
  remember: (authored: string, local: string) => void;
  forget: (authored: string) => void;
};

const Relocations = z.record(z.string(), RepoPath);

const stored = storedKey("repoRelocations", parsedOr(Relocations, {}), "Repository relocations");

export function storeRelocations(): RepoRelocations {
  return {
    get: (authored) => stored.read()[authored] ?? null,
    locals: () => Object.values(stored.read()),
    remember: (authored, local) => {
      const current = stored.read();
      if (current[authored] !== local) {
        stored.write({ ...current, [authored]: local });
      }
    },
    forget: (authored) => {
      const current = stored.read();
      if (current[authored] !== undefined) {
        stored.write(
          Object.fromEntries(Object.entries(current).filter(([key]) => key !== authored)),
        );
      }
    },
  };
}
