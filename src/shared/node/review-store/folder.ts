import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { errnoCode } from "../../errors";
import { classifyPath, type ReviewFiles } from "../../review-files/names";
import {
  byPath,
  foldedTwin,
  MAX_FOLDER_DEPTH,
  MAX_REVIEW_ENTRIES,
  REVIEW_MAX_BYTES,
  shownName,
  type ReviewSourceFailure,
} from "./limits";

// A review folder walked into the root-relative map the core reads. The walk is iterative (a stack
// of folders, never recursion) and every cap is checked on the listing before the work it bounds:
// the entry count when a folder's names come back, the depth before a folder is pushed, the sum of
// `lstat` sizes before a byte is read. Names Finder adds (`.DS_Store`, `__MACOSX/`) are passed over
// by the core's own rule (`classifyPath`), so the folder and its zip read the same files; any other
// name is handed to the core, which refuses it or names it as left out, by mode.
//
// Two names in one folder that a Mac's volume stores as one file (`FINDINGS/` beside `findings/`,
// which only a case-sensitive volume can hold) are refused, as the zip reader refuses them: copied
// to a Mac, or zipped and extracted there, the two merge, and the review that arrives is not the one
// read here.
//
// Nothing inside is followed, as far as node lets a path-based walk promise that. Covered: a link
// the walk meets is refused (`lstat`); a file is opened with `O_NOFOLLOW`, non-blocking, and its
// descriptor's device and inode must be the ones the walk's `lstat` recorded, so a file or any
// folder above it swapped after the walk (for a link to elsewhere, a FIFO, another file) is
// refused as changed rather than read through or blocked on; a folder whose device and inode,
// looked up again once its listing is `lstat`ed, are not the ones recorded is refused the same
// way, so a folder swapped for a link during the walk and left so is caught too. Not covered: a
// writer who swaps a folder for a link before its listing and back again before that second look,
// and then again before the read, can still have a file outside the review read. Closing that
// needs an open relative to a folder's descriptor (`openat`, `fdopendir`), which node does not
// offer. Whoever can do that can also put any bytes they like in the folder itself; what the race
// adds is reading a file of the reader's that the writer could not read.

export type FolderRead = { ok: true; files: ReviewFiles; modifiedMs: number } | ReviewSourceFailure;

/** What a file is on disk, whatever path reaches it: the pair a swapped path changes. As bigints,
 * because an inode number is 64 bits and a `number` would round the high ones together. */
export type FileIdentity = { dev: bigint; ino: bigint };

/** A file the walk found, before it is read. */
type Found = { path: string; absolute: string; size: number; identity: FileIdentity };

/** A folder still to list, by its path on disk and inside the review, and what it was when the
 * walk met it. */
type Pending = { absolute: string; path: string; depth: number; identity: FileIdentity };

/** Files opened at once while reading: enough to overlap the reads, far below a process's limit
 * on open descriptors. */
const READ_BATCH = 32;

function unreadable(error: unknown): ReviewSourceFailure {
  return { ok: false, code: "unreadable", errno: errnoCode(error) ?? null };
}

function identityOf(stats: BigIntStats): FileIdentity {
  return { dev: stats.dev, ino: stats.ino };
}

function sameIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

/** What the walk learned without reading a byte: every file to read, and the stamp below. */
type FolderWalk = { ok: true; found: Found[]; stamp: FolderStamp } | ReviewSourceFailure;

/** What a folder's contents are, as far as `lstat` can tell without reading them: the newest mtime
 * among the root and everything walked (a folder's own mtime moves only when an entry directly in
 * it is added, removed or renamed, never when a file inside is edited), how many names the walk
 * listed, and the bytes its files hold. Any edit, addition, removal or rename inside moves one of
 * them, short of a rewrite that keeps a file's size inside one mtime tick. */
export type FolderStamp = { modifiedMs: number; entries: number; bytes: number };

/** The folder at `root` (already a real path), read whole. `modifiedMs` is the stamp's. */
export async function readFolder(root: string): Promise<FolderRead> {
  const walk = await walkFolder(root);
  if (!walk.ok) {
    return walk;
  }
  const files = new Map<string, Uint8Array>();
  const ordered = walk.found.toSorted((a, b) => byPath(a.path, b.path));
  for (let start = 0; start < ordered.length; start += READ_BATCH) {
    const read = await Promise.all(
      ordered.slice(start, start + READ_BATCH).map(async (file) => ({
        path: file.path,
        bytes: await readCapped(file.absolute, file.size, {
          kind: "inside",
          identity: file.identity,
        }),
      })),
    );
    for (const { path, bytes } of read) {
      if (!(bytes instanceof Uint8Array)) {
        return withName(bytes, path);
      }
      files.set(path, bytes);
    }
  }
  return { ok: true, files, modifiedMs: walk.stamp.modifiedMs };
}

/** The folder at `root` (already a real path) walked under every cap `readFolder` holds it to, and
 * no file opened: its stamp, or the refusal `readFolder` would answer. For a caller that keeps what
 * it read of a folder and must know, cheaply, whether it is still that folder (`main/review/recent.ts`). */
export async function folderStamp(
  root: string,
): Promise<{ ok: true; stamp: FolderStamp } | ReviewSourceFailure> {
  const walk = await walkFolder(root);
  return walk.ok ? { ok: true, stamp: walk.stamp } : walk;
}

async function walkFolder(root: string): Promise<FolderWalk> {
  let rootStats;
  try {
    rootStats = await lstat(root, { bigint: true });
  } catch (error) {
    return unreadable(error);
  }
  if (!rootStats.isDirectory()) {
    return { ok: false, code: "wrongType" };
  }
  const pending: Pending[] = [
    { absolute: root, path: "", depth: 0, identity: identityOf(rootStats) },
  ];
  const found: Found[] = [];
  let entries = 0;
  let onDisk = 0;
  let newest = Number(rootStats.mtimeMs);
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
    const twin = foldedTwin(names.toSorted());
    if (twin !== null) {
      const path = folder.path === "" ? twin : `${folder.path}/${twin}`;
      return { ok: false, code: "duplicateEntry", name: shownName(path) };
    }
    const listed = await Promise.all(
      names.toSorted().map(async (name) => {
        const absolute = join(folder.absolute, name);
        const path = folder.path === "" ? name : `${folder.path}/${name}`;
        try {
          return {
            ok: true as const,
            absolute,
            path,
            stats: await lstat(absolute, { bigint: true }),
          };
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
      newest = Math.max(newest, Number(stats.mtimeMs));
      const identity = identityOf(stats);
      if (stats.isDirectory()) {
        if (folder.depth + 1 > MAX_FOLDER_DEPTH) {
          return { ok: false, code: "tooDeep", name: shownName(path) };
        }
        pending.push({ absolute, path, depth: folder.depth + 1, identity });
      } else if (stats.isFile()) {
        const size = Number(stats.size);
        onDisk += size;
        if (onDisk > REVIEW_MAX_BYTES) {
          return { ok: false, code: "tooLarge", measure: "onDisk" };
        }
        found.push({ path, absolute, size, identity });
      } else {
        return { ok: false, code: "specialFile", name: shownName(path) };
      }
    }
    if (!(await stillThere(folder))) {
      return { ok: false, code: "changedWhileReading", name: shownName(folder.path || ".") };
    }
  }
  return { ok: true, found, stamp: { modifiedMs: newest, entries, bytes: onDisk } };
}

/** Whether the path the walk listed `folder` by still reaches the folder it met: a folder swapped
 * for a link after the walk met it was listed through the link. */
async function stillThere(folder: Pending): Promise<boolean> {
  try {
    return sameIdentity(identityOf(await stat(folder.absolute, { bigint: true })), folder.identity);
  } catch {
    // Gone, or no longer reachable: either way not the folder the walk met.
    return false;
  }
}

/** A failed read, about the entry at `path`. */
function withName(failed: CappedFailure, path: string): ReviewSourceFailure {
  const name = shownName(path);
  switch (failed.kind) {
    case "grew":
    case "swapped":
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
  /** Open, the file is not the one the walk recorded. */
  | { kind: "swapped" }
  | { kind: "link" }
  | { kind: "special" }
  | { kind: "error"; error: unknown };

/** Which file a capped read is of: the review's own path, which may be a link and is followed, or
 * an entry of a folder, opened without following a link and held to what the walk recorded. */
export type CappedOpen = { kind: "top" } | { kind: "inside"; identity: FileIdentity };

/** The bytes of the regular file at `absolute`, at most `limit` of them: a file that holds more
 * than its `lstat` said has changed since, and is refused rather than read to whatever size it
 * grew to. Opened non-blocking and checked once open, so a FIFO in the file's place answers at
 * once instead of waiting for a writer. */
export async function readCapped(
  absolute: string,
  limit: number,
  what: CappedOpen,
): Promise<Uint8Array | CappedFailure> {
  const follow = what.kind === "inside" ? constants.O_NOFOLLOW : 0;
  let handle;
  try {
    handle = await open(absolute, constants.O_RDONLY | constants.O_NONBLOCK | follow);
  } catch (error) {
    return errnoCode(error) === "ELOOP" ? { kind: "link" } : { kind: "error", error };
  }
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile()) {
      return { kind: "special" };
    }
    if (what.kind === "inside" && !sameIdentity(identityOf(opened), what.identity)) {
      return { kind: "swapped" };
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
