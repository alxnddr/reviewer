import { classifyPath } from "../../review-files/names";
import {
  byPath,
  sameFileKey,
  MAX_FOLDER_DEPTH,
  shownName,
  type CorruptReason,
  type ReviewSourceFailure,
} from "./limits";

const LOCAL_SIGNATURE = 0x04_03_4b_50;
const LOCAL_RECORD_BYTES = 30;
const DESCRIPTOR_SIGNATURE = 0x08_07_4b_50;
const DESCRIPTOR_FIELDS_BYTES = 12;
const SIGNATURE_BYTES = 4;
const FLAG_DESCRIPTOR = 0x8;

export type Entry = {
  path: string;
  nameBytes: Uint8Array;
  directory: boolean;
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
};

export type Located = Entry & { dataStart: number };

export type Placed = { entry: Located; path: string };

type Location = { ok: true; entries: Located[] } | ReviewSourceFailure;

export function locateEntries(
  bytes: Uint8Array,
  view: DataView,
  entries: readonly Entry[],
  directoryStart: number,
): Location {
  const located: Located[] = [];
  const regions: Region[] = [];
  for (const entry of entries) {
    const local = localRegion(bytes, view, entry, directoryStart);
    if (local === "truncated") {
      return { ok: false, code: "notAZip", reason: "truncated" };
    }
    if (local === "mismatch") {
      return corrupt(entry.path, "headerMismatch");
    }
    located.push({ ...entry, dataStart: local.dataStart });
    regions.push({ path: entry.path, start: entry.localOffset, end: local.end });
  }
  // Regions must tile the file: a stray byte is where a second zip, which unzip would extract, can hide.
  const ordered = regions.toSorted((a, b) => a.start - b.start);
  let covered = 0;
  for (const region of ordered) {
    if (region.start < covered) {
      return corrupt(region.path, "overlap");
    }
    if (region.start > covered) {
      return { ok: false, code: "notAZip", reason: "strayBytes" };
    }
    covered = region.end;
  }
  if (covered !== directoryStart) {
    return { ok: false, code: "notAZip", reason: "strayBytes" };
  }
  return { ok: true, entries: located };
}

type Region = { path: string; start: number; end: number };

type LocalRegion = { dataStart: number; end: number } | "truncated" | "mismatch";

function localRegion(
  bytes: Uint8Array,
  view: DataView,
  entry: Entry,
  directoryStart: number,
): LocalRegion {
  const offset = entry.localOffset;
  if (offset + LOCAL_RECORD_BYTES > directoryStart) {
    return "truncated";
  }
  const nameLength = view.getUint16(offset + 26, true);
  const extraLength = view.getUint16(offset + 28, true);
  const nameStart = offset + LOCAL_RECORD_BYTES;
  const dataStart = nameStart + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > directoryStart) {
    return "truncated";
  }
  const sameHeader =
    view.getUint32(offset, true) === LOCAL_SIGNATURE &&
    view.getUint16(offset + 6, true) === entry.flags &&
    view.getUint16(offset + 8, true) === entry.method &&
    bytesEqual(bytes.subarray(nameStart, nameStart + nameLength), entry.nameBytes);
  if (!sameHeader) {
    return "mismatch";
  }
  const sums = [entry.crc, entry.compressedSize, entry.size];
  const local = [14, 18, 22].map((at) => view.getUint32(offset + at, true));
  if ((entry.flags & FLAG_DESCRIPTOR) === 0) {
    return valuesEqual(local, sums) ? { dataStart, end: dataEnd } : "mismatch";
  }
  // Info-ZIP on a pipe writes the size in the local header and leaves CRC and compressed size zero.
  if (!local.every((value, index) => value === 0 || value === sums[index])) {
    return "mismatch";
  }
  const descriptor = descriptorBytes(view, dataEnd, directoryStart, sums);
  return descriptor === null ? "mismatch" : { dataStart, end: dataEnd + descriptor };
}

function descriptorBytes(
  view: DataView,
  at: number,
  directoryStart: number,
  sums: readonly number[],
): number | null {
  const fieldsAt = (start: number): number[] | null =>
    start + DESCRIPTOR_FIELDS_BYTES > directoryStart
      ? null
      : [0, 4, 8].map((field) => view.getUint32(start + field, true));
  const signed =
    at + SIGNATURE_BYTES <= directoryStart && view.getUint32(at, true) === DESCRIPTOR_SIGNATURE;
  const afterSignature = signed ? fieldsAt(at + SIGNATURE_BYTES) : null;
  if (afterSignature !== null && valuesEqual(afterSignature, sums)) {
    return SIGNATURE_BYTES + DESCRIPTOR_FIELDS_BYTES;
  }
  const bare = fieldsAt(at);
  return bare !== null && valuesEqual(bare, sums) ? DESCRIPTOR_FIELDS_BYTES : null;
}

function valuesEqual(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

export function corrupt(path: string, reason: CorruptReason): ReviewSourceFailure {
  return { ok: false, code: "corruptEntry", name: shownName(path), reason };
}

const ROOT_FOLDERS: ReadonlySet<string> = new Set(["layers", "findings"]);

type Placement = { ok: true; files: Placed[] } | ReviewSourceFailure;

export function placeEntries(entries: readonly Located[]): Placement {
  const twin = duplicateOf(entries);
  if (twin !== null) {
    return { ok: false, code: "duplicateEntry", name: shownName(twin) };
  }
  const kept = entries.filter((entry) => classifyPath(entry.path).kind !== "ignored");
  const prefix = topFolder(kept);
  if (typeof prefix !== "string") {
    return prefix;
  }
  const files: Placed[] = [];
  for (const entry of kept) {
    const path = entry.path.slice(prefix.length);
    if (path === "" || classifyPath(path).kind === "ignored") {
      continue;
    }
    const segments = path.split("/");
    const depth = entry.directory ? segments.length : segments.length - 1;
    if (depth > MAX_FOLDER_DEPTH) {
      return { ok: false, code: "tooDeep", name: shownName(path) };
    }
    if (!entry.directory) {
      files.push({ entry, path });
    }
  }
  return { ok: true, files: files.toSorted((a, b) => byPath(a.path, b.path)) };
}

type Spelling = { path: string; folder: boolean };

// ditto merges folders that differ only by APFS folding, so the extracted review would differ from this read.
function duplicateOf(entries: readonly Entry[]): string | null {
  const entryKeys = new Set<string>();
  const spelt = new Map<string, Spelling>();
  for (const entry of entries) {
    const key = sameFileKey(entry.path);
    if (entryKeys.has(key)) {
      return entry.path;
    }
    entryKeys.add(key);
    const segments = entry.path.split("/");
    const spellings: Spelling[] = segments.map((_, index) => ({
      path: segments.slice(0, index + 1).join("/"),
      folder: index < segments.length - 1 || entry.directory,
    }));
    for (const spelling of spellings) {
      const folded = sameFileKey(spelling.path);
      const earlier = spelt.get(folded);
      if (earlier === undefined) {
        spelt.set(folded, spelling);
      } else if (earlier.path !== spelling.path || earlier.folder !== spelling.folder) {
        return spelling.path;
      }
    }
  }
  return null;
}

function topFolder(kept: readonly Entry[]): string | ReviewSourceFailure {
  if (kept.some((entry) => !entry.directory && !entry.path.includes("/"))) {
    return "";
  }
  const tops = [...new Set(kept.map((entry) => entry.path.split("/")[0] ?? ""))];
  const [only] = tops;
  if (tops.length === 1 && only !== undefined) {
    return `${only}/`;
  }
  if (tops.every((top) => ROOT_FOLDERS.has(top))) {
    return "";
  }
  return {
    ok: false,
    code: "manyTopFolders",
    names: tops.slice(0, 2).map((top) => shownName(top)),
  };
}
