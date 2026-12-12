import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { errnoCode } from "../../errors";
import { classifyPath, type ReviewFiles } from "../../review-files/names";
import {
  byPath,
  MAX_FOLDER_DEPTH,
  MAX_REVIEW_ENTRIES,
  REVIEW_MAX_BYTES,
  shownName,
  type ReviewSourceFailure,
} from "./limits";

// A review folder walked into the root-relative map the core reads. The walk is iterative (a stack
// of folders, never recursion) and every cap is checked on the listing before the work it bounds:
// the entry count when a folder's names come back, the depth before a folder is pushed, the sum of
// `lstat` sizes before a byte is read. Nothing inside is followed: an entry is `lstat`ed, a link
// is refused, and a file is opened with `O_NOFOLLOW` and checked to be a regular file once open,
// so a link or a FIFO swapped in after the walk is refused rather than read through or blocked on.
// Names Finder adds (`.DS_Store`, `__MACOSX/`) are passed over by the core's own rule
// (`classifyPath`), so the folder and its zip read the same files; any other name is handed to the
// core, which refuses it or names it as left out, by mode.

export type FolderRead = { ok: true; files: ReviewFiles; modifiedMs: number } | ReviewSourceFailure;

/** A file the walk found, before it is read. */
type Found = { path: string; absolute: string; size: number };

/** A folder still to list, by its path on disk and inside the review. */
type Pending = { absolute: string; path: string; depth: number };

/** Files opened at once while reading: enough to overlap the reads, far below a process's limit
 * on open descriptors. */
const READ_BATCH = 32;

function unreadable(error: unknown): ReviewSourceFailure {
  return { ok: false, code: "unreadable", errno: errnoCode(error) ?? null };
}

/** The folder at `root` (already a real path), read whole. `modifiedMs` is the newest mtime among
 * the root and everything walked, because a folder's own mtime moves only when an entry directly
 * in it is added, removed or renamed, never when a file inside is edited. */
export async function readFolder(root: string, rootModifiedMs: number): Promise<FolderRead> {
  const pending: Pending[] = [{ absolute: root, path: "", depth: 0 }];
  const found: Found[] = [];
  let entries = 0;
  let onDisk = 0;
  let newest = rootModifiedMs;
  for (let folder = pending.pop(); folder !== undefined; folder = pending.pop()) {
    let names: string[];
    try {
      names = await readdir(folder.absolute);
    } catch (error) {
      return unreadable(error);
    }
    entries += names.length;
    if (entries > MAX_REVIEW_ENTRIES) {
      return { ok: false, code: "tooManyEntries" };
    }
    const listed = await Promise.all(
      names.toSorted().map(async (name) => {
        const absolute = join(folder.absolute, name);
        const path = folder.path === "" ? name : `${folder.path}/${name}`;
        try {
          return { ok: true as const, absolute, path, stats: await lstat(absolute) };
        } catch (error) {
          return { ok: false as const, error };
        }
      }),
    );
    for (const entry of listed) {
      if (!entry.ok) {
        return unreadable(entry.error);
      }
      const { absolute, path, stats } = entry;
      if (stats.isSymbolicLink()) {
        return { ok: false, code: "symlinkInside", name: shownName(path) };
      }
      if (classifyPath(path).kind === "ignored") {
        continue;
      }
      newest = Math.max(newest, stats.mtimeMs);
      if (stats.isDirectory()) {
        if (folder.depth + 1 > MAX_FOLDER_DEPTH) {
          return { ok: false, code: "tooDeep", name: shownName(path) };
        }
        pending.push({ absolute, path, depth: folder.depth + 1 });
      } else if (stats.isFile()) {
        onDisk += stats.size;
        if (onDisk > REVIEW_MAX_BYTES) {
          return { ok: false, code: "tooLarge", measure: "onDisk" };
        }
        found.push({ path, absolute, size: stats.size });
      } else {
        return { ok: false, code: "specialFile", name: shownName(path) };
      }
    }
  }
  const files = new Map<string, Uint8Array>();
  const ordered = found.toSorted((a, b) => byPath(a.path, b.path));
  for (let start = 0; start < ordered.length; start += READ_BATCH) {
    const read = await Promise.all(
      ordered.slice(start, start + READ_BATCH).map(async (file) => ({
        path: file.path,
        bytes: await readCapped(file.absolute, file.size, "inside"),
      })),
    );
    for (const { path, bytes } of read) {
      if (!(bytes instanceof Uint8Array)) {
        return withName(bytes, path);
      }
      files.set(path, bytes);
    }
  }
  return { ok: true, files, modifiedMs: newest };
}

/** A failed read, about the entry at `path`. */
function withName(failed: CappedFailure, path: string): ReviewSourceFailure {
  const name = shownName(path);
  switch (failed.kind) {
    case "grew":
      return { ok: false, code: "changedWhileReading", name };
    case "link":
      return { ok: false, code: "symlinkInside", name };
    case "special":
      return { ok: false, code: "specialFile", name };
    case "error":
      return unreadable(failed.error);
  }
}

/** Why a capped read did not return bytes. */
export type CappedFailure =
  | { kind: "grew" }
  | { kind: "link" }
  | { kind: "special" }
  | { kind: "error"; error: unknown };

/** The bytes of the regular file at `absolute`, at most `limit` of them: a file that holds more
 * than its `lstat` said has changed since, and is refused rather than read to whatever size it
 * grew to. `"inside"` opens without following a link, for an entry of a folder; `"top"` follows
 * one, for the review's own path, which may be a link. Opened non-blocking and checked once open,
 * so a FIFO in the file's place answers at once instead of waiting for a writer. */
export async function readCapped(
  absolute: string,
  limit: number,
  where: "inside" | "top",
): Promise<Uint8Array | CappedFailure> {
  const follow = where === "inside" ? constants.O_NOFOLLOW : 0;
  let handle;
  try {
    handle = await open(absolute, constants.O_RDONLY | constants.O_NONBLOCK | follow);
  } catch (error) {
    return errnoCode(error) === "ELOOP" ? { kind: "link" } : { kind: "error", error };
  }
  try {
    if (!(await handle.stat()).isFile()) {
      return { kind: "special" };
    }
    const buffer = new Uint8Array(limit + 1);
    let filled = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, null);
      filled += bytesRead;
      if (bytesRead === 0 || filled === buffer.length) {
        break;
      }
    }
    return filled > limit ? { kind: "grew" } : buffer.subarray(0, filled);
  } catch (error) {
    return { kind: "error", error };
  } finally {
    await handle.close();
  }
}
