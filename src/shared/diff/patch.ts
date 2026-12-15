import { ALTERNATE_FILE_NAMES_GIT, parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import { assertNever } from "../assert";

export type FileChangeStatus = "added" | "modified" | "deleted" | "renamed";

export type PatchFile = {
  path: string;
  previousPath: string | null;
  status: FileChangeStatus;
  isBinary: boolean;
  fileDiff: FileDiffMetadata;
};

export function filesByAnchorPath(files: readonly PatchFile[]): Map<string, PatchFile> {
  const byPath = new Map<string, PatchFile>();
  for (const file of files) {
    if (file.previousPath !== null) {
      byPath.set(file.previousPath, file);
    }
  }
  for (const file of files) {
    byPath.set(file.path, file);
  }
  return byPath;
}

export function fileChangeStatus(type: FileDiffMetadata["type"]): FileChangeStatus {
  switch (type) {
    case "new":
      return "added";
    case "change":
      return "modified";
    case "deleted":
      return "deleted";
    case "rename-pure":
    case "rename-changed":
      return "renamed";
    default:
      return assertNever(type);
  }
}

const RENAME_TO = "rename to ";

const FILE_BREAK_OR_BINARY_MARKER =
  /^(?:diff --git.*|rename to .*|Binary files |GIT binary patch)/gmu;

function binaryPaths(patch: string): Set<string> {
  const binary = new Set<string>();
  let current: string | undefined;
  FILE_BREAK_OR_BINARY_MARKER.lastIndex = 0;
  for (
    let match = FILE_BREAK_OR_BINARY_MARKER.exec(patch);
    match !== null;
    match = FILE_BREAK_OR_BINARY_MARKER.exec(patch)
  ) {
    const line = match[0];
    if (line.startsWith("diff --git")) {
      const names = ALTERNATE_FILE_NAMES_GIT.exec(line.trim());
      current = (names?.[3] ?? names?.[4])?.trim();
    } else if (current === undefined) {
      continue;
    } else if (line.startsWith(RENAME_TO)) {
      current = line.slice(RENAME_TO.length).trim();
    } else {
      binary.add(current);
    }
  }
  return binary;
}

export const ANALYSIS_CACHE_KEY = "analysis";

export function parsePatch(patch: string, cacheKeyPrefix: string): PatchFile[] {
  const files = parsePatchFiles(patch, cacheKeyPrefix).flatMap((parsed) => parsed.files);
  // Pierre's FileDiffMetadata has no binary flag; binaryPaths reads the raw markers.
  const binary = binaryPaths(patch);
  return files.map((fileDiff) => ({
    path: fileDiff.name,
    previousPath: fileDiff.prevName ?? null,
    status: fileChangeStatus(fileDiff.type),
    isBinary: binary.has(fileDiff.name),
    fileDiff,
  }));
}
