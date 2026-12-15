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

export type FolderRead = { ok: true; files: ReviewFiles; modifiedMs: number } | ReviewSourceFailure;

export type FileIdentity = { dev: bigint; ino: bigint };

type Found = { path: string; absolute: string; size: number; identity: FileIdentity };

type Pending = { absolute: string; path: string; depth: number; identity: FileIdentity };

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

type FolderWalk = { ok: true; found: Found[]; stamp: FolderStamp } | ReviewSourceFailure;

export type FolderStamp = { modifiedMs: number; entries: number; bytes: number };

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

// node has no openat/fdopendir; this re-check narrows, but cannot close, a swap-and-swap-back race.
async function stillThere(folder: Pending): Promise<boolean> {
  try {
    return sameIdentity(identityOf(await stat(folder.absolute, { bigint: true })), folder.identity);
  } catch {
    return false;
  }
}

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

export type CappedFailure =
  | { kind: "grew" }
  | { kind: "swapped" }
  | { kind: "link" }
  | { kind: "special" }
  | { kind: "error"; error: unknown };

export type CappedOpen = { kind: "top" } | { kind: "inside"; identity: FileIdentity };

export async function readCapped(
  absolute: string,
  limit: number,
  what: CappedOpen,
): Promise<Uint8Array | CappedFailure> {
  const follow = what.kind === "inside" ? constants.O_NOFOLLOW : 0;
  let handle;
  try {
    // O_NONBLOCK so a FIFO swapped into the file's place answers at once instead of blocking.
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
