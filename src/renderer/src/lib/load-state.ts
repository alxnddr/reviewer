import type { BranchList, GitFailure, LogEntry } from "../../../shared/git";
import type { PatchFile } from "../../../shared/diff/patch";

export type DiffState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "loaded"; loadId: number; files: PatchFile[] }
  | { phase: "empty" }
  | { phase: "unreadable" }
  | { phase: "failed"; failure: GitFailure };

export type LogState =
  | { phase: "loading" }
  | { phase: "loaded"; entries: LogEntry[] }
  | { phase: "failed"; failure: GitFailure };

export type BranchesState =
  | { phase: "loading" }
  | { phase: "loaded"; list: BranchList }
  | { phase: "failed"; failure: GitFailure };
