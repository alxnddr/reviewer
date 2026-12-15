// fflate/browser: the same code without the worker_threads import the CLI's builtin allow-list refuses.
import { Inflate, zipSync, type Zippable } from "fflate/browser";
import { classifyPath, type ReviewFiles } from "../../review-files/names";
import {
  badNameReason,
  byPath,
  foldersOf,
  sameFileKey,
  MAX_FOLDER_DEPTH,
  MAX_REVIEW_ENTRIES,
  REVIEW_MAX_BYTES,
  shownName,
  writeRefusal,
  type BadNameReason,
  type CapRefusal,
  type CorruptReason,
  type ReviewSourceFailure,
} from "./limits";

const END_SIGNATURE = 0x06_05_4b_50;
const CENTRAL_SIGNATURE = 0x02_01_4b_50;
const LOCAL_SIGNATURE = 0x04_03_4b_50;
const END_RECORD_BYTES = 22;
const CENTRAL_RECORD_BYTES = 46;
const LOCAL_RECORD_BYTES = 30;
const MAX_COMMENT_BYTES = 0xff_ff;
const ESCAPE_16 = 0xff_ff;
const ESCAPE_32 = 0xff_ff_ff_ff;

const DESCRIPTOR_SIGNATURE = 0x08_07_4b_50;
const DESCRIPTOR_FIELDS_BYTES = 12;
const SIGNATURE_BYTES = 4;

const FLAG_ENCRYPTED = 0x1;
const FLAG_DESCRIPTOR = 0x8;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
const HOST_UNIX = 3;
const MODE_TYPE_MASK = 0o170_000;
const TYPE_SYMLINK = 0o120_000;
const TYPE_FILE = 0o100_000;
const TYPE_DIRECTORY = 0o040_000;
const TYPE_NONE = 0;
const MODE_FILE = TYPE_FILE | 0o644;
const MODE_DIRECTORY = TYPE_DIRECTORY | 0o755;
const DOS_DIRECTORY = 0x10;

const INFLATE_CHUNK = 4096;

type Entry = {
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

type Located = Entry & { dataStart: number };

type Placed = { entry: Located; path: string };

export type ZipRead = { ok: true; files: ReviewFiles } | ReviewSourceFailure;

const nameDecoder = new TextDecoder("utf-8", { fatal: true });
const lossyDecoder = new TextDecoder("utf-8");

export function readZip(bytes: Uint8Array): ZipRead {
  if (bytes.length > REVIEW_MAX_BYTES) {
    return { ok: false, code: "tooLarge", measure: "onDisk" };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = endRecordAt(view);
  if (end === null) {
    return { ok: false, code: "notAZip", reason: "noEndRecord" };
  }
  const directory = readDirectory(bytes, view, end);
  if (!directory.ok) {
    return directory;
  }
  const located = locateEntries(bytes, view, directory.entries, directory.start);
  if (!located.ok) {
    return located;
  }
  const placed = placeEntries(located.entries);
  if (!placed.ok) {
    return placed;
  }
  return inflateEntries(bytes, placed.files);
}

// Only an end record whose comment reaches EOF, so a comment holding the signature cannot fake one.
function endRecordAt(view: DataView): number | null {
  const last = view.byteLength - END_RECORD_BYTES;
  const first = Math.max(0, last - MAX_COMMENT_BYTES);
  for (let offset = last; offset >= first; offset -= 1) {
    if (
      view.getUint32(offset, true) === END_SIGNATURE &&
      offset + END_RECORD_BYTES + view.getUint16(offset + 20, true) === view.byteLength
    ) {
      return offset;
    }
  }
  return null;
}

type Directory = { ok: true; entries: Entry[]; start: number } | ReviewSourceFailure;

function readDirectory(bytes: Uint8Array, view: DataView, end: number): Directory {
  const disk = view.getUint16(end + 4, true);
  const directoryDisk = view.getUint16(end + 6, true);
  const onThisDisk = view.getUint16(end + 8, true);
  const total = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  const start = view.getUint32(end + 16, true);
  if (
    [disk, directoryDisk, onThisDisk, total].includes(ESCAPE_16) ||
    size === ESCAPE_32 ||
    start === ESCAPE_32
  ) {
    return { ok: false, code: "notAZip", reason: "zip64" };
  }
  if (disk !== 0 || directoryDisk !== 0 || onThisDisk !== total) {
    return { ok: false, code: "notAZip", reason: "multiDisk" };
  }
  if (total > MAX_REVIEW_ENTRIES) {
    return { ok: false, code: "tooManyEntries" };
  }
  const directoryEnd = start + size;
  if (directoryEnd > end) {
    return { ok: false, code: "notAZip", reason: "truncated" };
  }
  if (directoryEnd < end) {
    return { ok: false, code: "notAZip", reason: "strayBytes" };
  }
  const entries: Entry[] = [];
  let offset = start;
  for (let index = 0; index < total; index += 1) {
    const record = readRecord(bytes, view, offset, directoryEnd);
    if (!record.ok) {
      return record;
    }
    entries.push(record.entry);
    offset = record.next;
  }
  if (offset !== directoryEnd) {
    return { ok: false, code: "notAZip", reason: "strayBytes" };
  }
  return { ok: true, entries, start };
}

type DirectoryRecord = { ok: true; entry: Entry; next: number } | ReviewSourceFailure;

function readRecord(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  directoryEnd: number,
): DirectoryRecord {
  if (
    offset + CENTRAL_RECORD_BYTES > directoryEnd ||
    view.getUint32(offset, true) !== CENTRAL_SIGNATURE
  ) {
    return { ok: false, code: "notAZip", reason: "truncated" };
  }
  const flags = view.getUint16(offset + 8, true);
  const method = view.getUint16(offset + 10, true);
  const crc = view.getUint32(offset + 16, true);
  const compressedSize = view.getUint32(offset + 20, true);
  const size = view.getUint32(offset + 24, true);
  const nameLength = view.getUint16(offset + 28, true);
  const extraLength = view.getUint16(offset + 30, true);
  const commentLength = view.getUint16(offset + 32, true);
  const diskStart = view.getUint16(offset + 34, true);
  const external = view.getUint32(offset + 38, true);
  const localOffset = view.getUint32(offset + 42, true);
  const nameStart = offset + CENTRAL_RECORD_BYTES;
  const next = nameStart + nameLength + extraLength + commentLength;
  if (next > directoryEnd) {
    return { ok: false, code: "notAZip", reason: "truncated" };
  }
  const nameBytes = bytes.subarray(nameStart, nameStart + nameLength);
  let name: string;
  try {
    name = nameDecoder.decode(nameBytes);
  } catch {
    return badName(lossyDecoder.decode(nameBytes), "notUtf8");
  }
  if (
    compressedSize === ESCAPE_32 ||
    size === ESCAPE_32 ||
    localOffset === ESCAPE_32 ||
    diskStart === ESCAPE_16
  ) {
    return { ok: false, code: "notAZip", reason: "zip64" };
  }
  if (diskStart !== 0) {
    return { ok: false, code: "notAZip", reason: "multiDisk" };
  }
  const directory = name.endsWith("/");
  const path = directory ? name.slice(0, -1) : name;
  const reason = badNameReason(path);
  if (reason !== null) {
    return badName(name, reason);
  }
  const shown = shownName(name);
  if ((flags & FLAG_ENCRYPTED) !== 0) {
    return { ok: false, code: "encryptedEntry", name: shown };
  }
  // ditto makes a symlink from the mode whatever host byte the entry claims.
  const type = (external >>> 16) & MODE_TYPE_MASK;
  if (type === TYPE_SYMLINK) {
    return { ok: false, code: "symlinkInside", name: shown };
  }
  if (type !== TYPE_NONE && type !== TYPE_FILE && type !== TYPE_DIRECTORY) {
    return { ok: false, code: "specialFile", name: shown };
  }
  if (!directory && method !== METHOD_STORED && method !== METHOD_DEFLATE) {
    return { ok: false, code: "unsupportedMethod", name: shown, method };
  }
  return {
    ok: true,
    entry: { path, nameBytes, directory, flags, method, crc, compressedSize, size, localOffset },
    next,
  };
}

function badName(name: string, reason: BadNameReason): ReviewSourceFailure {
  return { ok: false, code: "badEntryName", name: shownName(name), reason };
}

const ROOT_FOLDERS: ReadonlySet<string> = new Set(["layers", "findings"]);

type Placement = { ok: true; files: Placed[] } | ReviewSourceFailure;

function placeEntries(entries: readonly Located[]): Placement {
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

type Location = { ok: true; entries: Located[] } | ReviewSourceFailure;

function locateEntries(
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

function corrupt(path: string, reason: CorruptReason): ReviewSourceFailure {
  return { ok: false, code: "corruptEntry", name: shownName(path), reason };
}

function inflateEntries(bytes: Uint8Array, placed: readonly Placed[]): ZipRead {
  const declared = placed.reduce((sum, { entry }) => sum + entry.size, 0);
  if (declared > REVIEW_MAX_BYTES) {
    return { ok: false, code: "tooLarge", measure: "declared" };
  }
  const files = new Map<string, Uint8Array>();
  for (const { entry, path } of placed) {
    const data = bytes.subarray(entry.dataStart, entry.dataStart + entry.compressedSize);
    const content = entry.method === METHOD_STORED ? data.slice() : inflateCapped(data, entry.size);
    if (content === "corrupt") {
      return corrupt(path, "inflate");
    }
    if (content === "tooLarge" || content.length !== entry.size) {
      return corrupt(path, "size");
    }
    if (crc32(content) !== entry.crc) {
      return corrupt(path, "crc");
    }
    files.set(path, content);
  }
  return { ok: true, files };
}

function inflateCapped(data: Uint8Array, limit: number): Uint8Array | "tooLarge" | "corrupt" {
  const chunks: Uint8Array[] = [];
  const inflated = { total: 0, over: false };
  const inflater = new Inflate((chunk) => {
    inflated.total += chunk.length;
    inflated.over ||= inflated.total > limit;
    if (!inflated.over) {
      chunks.push(chunk);
    }
  });
  try {
    let offset = 0;
    do {
      const end = Math.min(offset + INFLATE_CHUNK, data.length);
      inflater.push(data.subarray(offset, end), end === data.length);
      offset = end;
    } while (offset < data.length && !inflated.over);
  } catch {
    return "corrupt";
  }
  if (inflated.over) {
    return "tooLarge";
  }
  const out = new Uint8Array(inflated.total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) === 0 ? value >>> 1 : 0xed_b8_83_20 ^ (value >>> 1);
  }
  return value;
});

const ALL_ONES = 0xff_ff_ff_ff;
const UINT32_RANGE = 2 ** 32;

export function crc32(bytes: Uint8Array): number {
  let crc = ALL_ONES;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  const signed = crc ^ ALL_ONES;
  return signed < 0 ? signed + UINT32_RANGE : signed;
}

// fflate writes MS-DOS local time, so the date is built from local fields to be identical in every time zone.
const FIXED_MTIME = new Date(1980, 0, 1);

const LEVEL = 6;

export type ZipWrite =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; code: "badEntryName"; name: string; reason: BadNameReason }
  | CapRefusal;

const TOP_FOLDER_ENTRIES = 1;

export function zipReview(files: ReviewFiles, rootName: string): ZipWrite {
  const rootReason = rootName.includes("/") ? "malformed" : badNameReason(rootName);
  if (rootReason !== null) {
    return { ok: false, code: "badEntryName", name: shownName(rootName), reason: rootReason };
  }
  const entries: [string, Uint8Array][] = [];
  for (const [path, bytes] of files) {
    const reason = badNameReason(path);
    if (reason !== null) {
      return { ok: false, code: "badEntryName", name: shownName(path), reason };
    }
    entries.push([`${rootName}/${path}`, bytes]);
  }
  const refusal = writeRefusal(files, TOP_FOLDER_ENTRIES);
  if (refusal !== null) {
    return refusal;
  }
  const folders = [
    rootName,
    ...[...foldersOf(files.keys())].map((folder) => `${rootName}/${folder}`),
  ];
  const named: [string, Zippable[string]][] = [
    ...folders.map((name): [string, Zippable[string]] => [
      `${name}/`,
      [new Uint8Array(0), { level: 0, attrs: (MODE_DIRECTORY << 16) | DOS_DIRECTORY }],
    ]),
    ...entries.map(([name, bytes]): [string, Zippable[string]] => [name, bytes]),
  ];
  const sorted = named.toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const bytes = zipSync(Object.fromEntries(sorted), {
    level: LEVEL,
    mtime: FIXED_MTIME,
    os: HOST_UNIX,
    attrs: MODE_FILE << 16,
  });
  return bytes.length > REVIEW_MAX_BYTES
    ? { ok: false, code: "tooLarge", measure: "onDisk" }
    : { ok: true, bytes };
}
