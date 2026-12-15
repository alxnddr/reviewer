import type { ReviewLayer } from "../../../shared/review";
import type { PatchFile } from "../../../shared/diff/patch";
import { soloFiles } from "../../../shared/layers";

export function fileSignature(file: PatchFile): string {
  const { newObjectId, prevObjectId, hunks } = file.fileDiff;
  const identity = `${file.status}:${file.previousPath ?? ""}`;
  if (newObjectId !== undefined || prevObjectId !== undefined) {
    return `${identity}:${prevObjectId ?? ""}..${newObjectId ?? ""}`;
  }
  const shape = hunks
    .map(
      (hunk) =>
        `${hunk.additionStart},${hunk.additionCount},${hunk.deletionStart},${hunk.deletionCount}`,
    )
    .join(";");
  return `${identity}:${shape}`;
}

export type ReadFiles = ReadonlyMap<string, string>;

export const NO_READ_FILES: ReadFiles = new Map();

export function isFileRead(readFiles: ReadFiles, file: PatchFile): boolean {
  return readFiles.get(file.path) === fileSignature(file);
}

const signaturesCache = new WeakMap<readonly PatchFile[], ReadonlyMap<string, string>>();

export function fileSignatures(files: readonly PatchFile[]): ReadonlyMap<string, string> {
  const cached = signaturesCache.get(files);
  if (cached !== undefined) {
    return cached;
  }
  const map = new Map<string, string>();
  for (const file of files) {
    map.set(file.path, fileSignature(file));
  }
  signaturesCache.set(files, map);
  return map;
}

export function readPaths(files: readonly PatchFile[], readFiles: ReadFiles): ReadonlySet<string> {
  const paths = new Set<string>();
  for (const file of files) {
    if (isFileRead(readFiles, file)) {
      paths.add(file.path);
    }
  }
  return paths;
}

export type ReadTally = { read: number; total: number };

export function tallyRead(files: readonly PatchFile[], readFiles: ReadFiles): ReadTally {
  let read = 0;
  for (const file of files) {
    if (isFileRead(readFiles, file)) {
      read += 1;
    }
  }
  return { read, total: files.length };
}

export function layerTally(
  files: readonly PatchFile[],
  layer: ReviewLayer,
  layers: readonly ReviewLayer[],
  readFiles: ReadFiles,
): ReadTally {
  return tallyRead(soloFiles(files, layer, layers), readFiles);
}

export function isFullyRead(tally: ReadTally): boolean {
  return tally.total > 0 && tally.read === tally.total;
}

export function markFilesRead(
  readFiles: ReadFiles,
  files: readonly PatchFile[],
  read: boolean,
): ReadFiles {
  const next = new Map(readFiles);
  let changed = false;
  for (const file of files) {
    if (read) {
      const signature = fileSignature(file);
      if (next.get(file.path) !== signature) {
        next.set(file.path, signature);
        changed = true;
      }
    } else if (next.delete(file.path)) {
      changed = true;
    }
  }
  return changed ? next : readFiles;
}

export const NO_COLLAPSED_FILES: ReadonlySet<string> = new Set();

export function withCollapsed(
  collapsed: ReadonlySet<string>,
  paths: readonly string[],
  folded: boolean,
): ReadonlySet<string> {
  const next = new Set(collapsed);
  let changed = false;
  for (const path of paths) {
    if (folded) {
      if (!next.has(path)) {
        next.add(path);
        changed = true;
      }
    } else if (next.delete(path)) {
      changed = true;
    }
  }
  return changed ? next : collapsed;
}

export function nextUnreadLayer(
  files: readonly PatchFile[],
  layers: readonly ReviewLayer[],
  readFiles: ReadFiles,
): string | null {
  for (const layer of layers) {
    const tally = layerTally(files, layer, layers, readFiles);
    if (tally.total > 0 && tally.read < tally.total) {
      return layer.id;
    }
  }
  return null;
}

export function nextUnreadFile(
  files: readonly PatchFile[],
  readFiles: ReadFiles,
  from: string | null,
): string | null {
  const start = files.findIndex((file) => file.path === from);
  for (let index = start + 1; index < files.length; index += 1) {
    const file = files[index];
    if (file !== undefined && !isFileRead(readFiles, file)) {
      return file.path;
    }
  }
  return null;
}
