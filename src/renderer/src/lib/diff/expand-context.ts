import type {
  FileContents,
  FileDiffContentsLoader,
  FileDiffLoadedFiles,
  FileDiffMetadata,
} from "@pierre/diffs";
import { assertNever } from "../../../../shared/assert";
import type {
  DiffSelection,
  FileAtRef,
  FileContentsRequest,
  FileContentsResponse,
  FileContentsSource,
  RepoPath,
} from "../../../../shared/git";

export const EXPANSION_LINE_COUNT = 20;

export type ExpansionSources = { oldSource: FileContentsSource; newSource: FileContentsSource };

export function expansionSources(selection: DiffSelection): ExpansionSources {
  switch (selection.kind) {
    case "branches":
    case "reviewRefs":
      return {
        oldSource: { kind: "ref", ref: selection.base },
        newSource: { kind: "ref", ref: selection.head },
      };
    case "commitRange":
      return {
        oldSource: { kind: "parentOf", commit: selection.first },
        newSource: { kind: "ref", ref: selection.last },
      };
    case "commitRangeWithUncommitted":
      return {
        oldSource: { kind: "parentOf", commit: selection.first },
        newSource: { kind: "worktree" },
      };
    case "uncommitted":
      return { oldSource: { kind: "head" }, newSource: { kind: "worktree" } };
    default:
      return assertNever(selection);
  }
}

function fileContents(name: string, side: Extract<FileAtRef, { kind: "present" }>): FileContents {
  return { name, contents: side.text };
}

type LoadPaths = { oldPath: string; newPath: string };

export function toLoadedFiles(
  paths: LoadPaths,
  oldSide: FileAtRef,
  newSide: FileAtRef,
): FileDiffLoadedFiles {
  if (newSide.kind === "absent") {
    throw new Error("cannot expand a diff whose new side has no blob at its ref");
  }
  const newFile = fileContents(paths.newPath, newSide);
  return oldSide.kind === "absent"
    ? { oldFile: null, newFile }
    : { oldFile: fileContents(paths.oldPath, oldSide), newFile };
}

export type FileContentsFetch = (request: FileContentsRequest) => Promise<FileContentsResponse>;

async function readSide(
  fetch: FileContentsFetch,
  repoPath: RepoPath,
  source: FileContentsSource,
  path: string,
): Promise<FileAtRef> {
  const response = await fetch({ repoPath, source, path });
  if (!response.ok) {
    throw new Error(`file read failed: ${response.failure.code}`);
  }
  return response.value;
}

export function createExpandLoader(
  repoPath: RepoPath,
  sources: ExpansionSources,
  fetch: FileContentsFetch,
): FileDiffContentsLoader {
  return async (fileDiff: FileDiffMetadata): Promise<FileDiffLoadedFiles> => {
    const oldPath = fileDiff.prevName ?? fileDiff.name;
    const newPath = fileDiff.name;
    const [oldSide, newSide] = await Promise.all([
      readSide(fetch, repoPath, sources.oldSource, oldPath),
      readSide(fetch, repoPath, sources.newSource, newPath),
    ]);
    return toLoadedFiles({ oldPath, newPath }, oldSide, newSide);
  };
}

export type ExpandLoaderInputs = {
  frozen: boolean;
  repoPath: RepoPath | null;
  selection: DiffSelection | null;
  fetch: FileContentsFetch | null;
};

export function resolveExpandLoader(inputs: ExpandLoaderInputs): FileDiffContentsLoader | null {
  const { frozen, repoPath, selection, fetch } = inputs;
  if (frozen || repoPath === null || selection === null || fetch === null) {
    return null;
  }
  return createExpandLoader(repoPath, expansionSources(selection), fetch);
}

export type ExpansionOptions = {
  expandUnchanged: false;
  expansionLineCount: number;
  loadDiffFiles?: FileDiffContentsLoader;
};

export function expansionOptions(loadDiffFiles: FileDiffContentsLoader | null): ExpansionOptions {
  return {
    expandUnchanged: false,
    expansionLineCount: EXPANSION_LINE_COUNT,
    ...(loadDiffFiles === null ? {} : { loadDiffFiles }),
  };
}
