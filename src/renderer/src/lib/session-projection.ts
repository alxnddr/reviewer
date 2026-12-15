import type { CommitSha, RepoInfo } from "../../../shared/git";
import type { Session } from "../../../shared/session";
import type { DiffState, LogState } from "./load-state";
import type { ReadFiles } from "./read-progress";
import {
  discardRecords,
  pruneDiscards,
  type CommentDiscards,
} from "../../../shared/comment-discard";

export function headShaOf(log: LogState | null): CommitSha | null {
  if (log === null || log.phase !== "loaded") {
    return null;
  }
  for (const entry of log.entries) {
    if (entry.kind === "commit") {
      return entry.commit.sha;
    }
  }
  return null;
}

export type PersistedSlice = Omit<
  Session,
  "source" | "readFiles" | "collapsedFiles" | "resolvedComments"
> & {
  repo: RepoInfo;
  readFiles: ReadFiles;
  collapsedFiles: ReadonlySet<string>;
  discards: CommentDiscards;
  diff: DiffState;
};

export function persistedSession(slice: PersistedSlice): Session {
  return {
    id: slice.id,
    source: { kind: "local", repo: slice.repo },
    head: slice.head,
    base: slice.base,
    commitSelection: slice.commitSelection,
    selectedFilePath: slice.selectedFilePath,
    scrollTop: slice.scrollTop,
    comments: slice.comments,
    layers: slice.layers,
    overview: slice.overview,
    reviewDiff: slice.reviewDiff,
    reviewSubrange: slice.reviewSubrange,
    reviewOrigin: slice.reviewOrigin,
    reviewPath: slice.reviewPath,
    readFiles: Object.fromEntries(slice.readFiles),
    collapsedFiles: [...slice.collapsedFiles],
    foldsSeeded: slice.foldsSeeded,
    resolvedComments: discardRecords(pruneDiscards(slice.discards, slice.comments)),
    readTotal: slice.diff.phase === "loaded" ? slice.diff.files.length : slice.readTotal,
  };
}
