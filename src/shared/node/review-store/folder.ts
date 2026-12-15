import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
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

type FolderRead = { ok: true; files: ReviewFiles; modifiedMs: number } | ReviewSourceFailure;

type FileIdentity = { dev: bigint; ino: bigint };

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

type FolderStamp = { modifiedMs: number; entries: number; bytes: number };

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
        return insideFailure(bytes, path);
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

type Listed = { absolute: string; path: string; stats: BigIntStats };

type Walk = { found: Found[]; pending: Pending[]; entries: number; onDisk: number; newest: number };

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
  const walk: Walk = {
    found: [],
    pending: [{ absolute: root, path: "", depth: 0, identity: identityOf(rootStats) }],
    entries: 0,
    onDisk: 0,
    newest: Number(rootStats.mtimeMs),
  };
  for (let folder = walk.pending.pop(); folder !== undefined; folder = walk.pending.pop()) {
    const listed = await listFolder(folder, walk);
    if (!Array.isArray(listed)) {
      return listed;
    }
    for (const entry of listed) {
      const refusal = takeEntry(walk, folder, entry);
      if (refusal !== null) {
        return refusal;
      }
    }
    if (!(await stillThere(folder))) {
      return { ok: false, code: "changedWhileReading", name: shownName(folder.path || ".") };
    }
  }
  const stamp = { modifiedMs: walk.newest, entries: walk.entries, bytes: walk.onDisk };
  return { ok: true, found: walk.found, stamp };
}

async function listFolder(folder: Pending, walk: Walk): Promise<Listed[] | ReviewSourceFailure> {
  let names: string[];
  try {
    names = (await readdir(folder.absolute)).toSorted();
  } catch (error) {
    return unreadable(error);
  }
  walk.entries += names.length;
  if (walk.entries > MAX_REVIEW_ENTRIES) {
    return { ok: false, code: "tooManyEntries" };
  }
  const pathOf = (name: string): string => (folder.path === "" ? name : `${folder.path}/${name}`);
  const twin = foldedTwin(names);
  if (twin !== null) {
    return { ok: false, code: "duplicateEntry", name: shownName(pathOf(twin)) };
  }
  const listed: Listed[] = [];
  const settled = await Promise.allSettled(
    names.map((name) => lstat(join(folder.absolute, name), { bigint: true })),
  );
  for (const [index, name] of names.entries()) {
    const answer = settled[index];
    if (answer === undefined || answer.status === "rejected") {
      return unreadable(answer?.reason);
    }
    listed.push({ absolute: join(folder.absolute, name), path: pathOf(name), stats: answer.value });
  }
  return listed;
}

function takeEntry(walk: Walk, folder: Pending, entry: Listed): ReviewSourceFailure | null {
  const { absolute, path, stats } = entry;
  if (stats.isSymbolicLink()) {
    return { ok: false, code: "symlinkInside", name: shownName(path) };
  }
  if (classifyPath(path).kind === "ignored") {
    return null;
  }
  walk.newest = Math.max(walk.newest, Number(stats.mtimeMs));
  const identity = identityOf(stats);
  if (stats.isDirectory()) {
    if (folder.depth + 1 > MAX_FOLDER_DEPTH) {
      return { ok: false, code: "tooDeep", name: shownName(path) };
    }
    walk.pending.push({ absolute, path, depth: folder.depth + 1, identity });
    return null;
  }
  if (!stats.isFile()) {
    return { ok: false, code: "specialFile", name: shownName(path) };
  }
  const size = Number(stats.size);
  walk.onDisk += size;
  if (walk.onDisk > REVIEW_MAX_BYTES) {
    return { ok: false, code: "tooLarge", measure: "onDisk" };
  }
  walk.found.push({ path, absolute, size, identity });
  return null;
}

// node has no openat/fdopendir; this re-check narrows, but cannot close, a swap-and-swap-back race.
async function stillThere(folder: Pending): Promise<boolean> {
  try {
    return sameIdentity(identityOf(await stat(folder.absolute, { bigint: true })), folder.identity);
  } catch {
    return false;
  }
}

function insideFailure(failed: CappedFailure, path: string): ReviewSourceFailure {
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

export function topFailure(failed: CappedFailure, path: string): ReviewSourceFailure {
  switch (failed.kind) {
    case "grew":
    case "swapped":
      return { ok: false, code: "changedWhileReading", name: shownName(basename(path)) };
    case "special":
    case "link":
      return { ok: false, code: "wrongType" };
    case "error":
      return unreadable(failed.error);
  }
}

type CappedFailure =
  | { kind: "grew" }
  | { kind: "swapped" }
  | { kind: "link" }
  | { kind: "special" }
  | { kind: "error"; error: unknown };

type CappedOpen = { kind: "top" } | { kind: "inside"; identity: FileIdentity };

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
