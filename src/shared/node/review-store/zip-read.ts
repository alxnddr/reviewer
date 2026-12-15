// fflate/browser: the same code without the worker_threads import the CLI's builtin allow-list refuses.
import { Inflate } from "fflate/browser";
import type { ReviewFiles } from "../../review-files/names";
import {
  badNameReason,
  MAX_REVIEW_ENTRIES,
  REVIEW_MAX_BYTES,
  shownName,
  type BadNameReason,
  type ReviewSourceFailure,
} from "./limits";
import { corrupt, locateEntries, placeEntries, type Entry, type Placed } from "./zip-entries";
import { crc32, TYPE_DIRECTORY, TYPE_FILE } from "./zip-format";

const END_SIGNATURE = 0x06_05_4b_50;
const CENTRAL_SIGNATURE = 0x02_01_4b_50;
const END_RECORD_BYTES = 22;
const CENTRAL_RECORD_BYTES = 46;
const MAX_COMMENT_BYTES = 0xff_ff;
const ESCAPE_16 = 0xff_ff;
const ESCAPE_32 = 0xff_ff_ff_ff;

const FLAG_ENCRYPTED = 0x1;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
const MODE_TYPE_MASK = 0o170_000;
const TYPE_SYMLINK = 0o120_000;
const TYPE_NONE = 0;

const INFLATE_CHUNK = 4096;

type ZipRead = { ok: true; files: ReviewFiles } | ReviewSourceFailure;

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

type RecordFields = {
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  nameLength: number;
  extraLength: number;
  commentLength: number;
  diskStart: number;
  external: number;
  localOffset: number;
};

function recordFields(view: DataView, offset: number): RecordFields {
  return {
    flags: view.getUint16(offset + 8, true),
    method: view.getUint16(offset + 10, true),
    crc: view.getUint32(offset + 16, true),
    compressedSize: view.getUint32(offset + 20, true),
    size: view.getUint32(offset + 24, true),
    nameLength: view.getUint16(offset + 28, true),
    extraLength: view.getUint16(offset + 30, true),
    commentLength: view.getUint16(offset + 32, true),
    diskStart: view.getUint16(offset + 34, true),
    external: view.getUint32(offset + 38, true),
    localOffset: view.getUint32(offset + 42, true),
  };
}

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
  const fields = recordFields(view, offset);
  const nameStart = offset + CENTRAL_RECORD_BYTES;
  const next = nameStart + fields.nameLength + fields.extraLength + fields.commentLength;
  if (next > directoryEnd) {
    return { ok: false, code: "notAZip", reason: "truncated" };
  }
  const nameBytes = bytes.subarray(nameStart, nameStart + fields.nameLength);
  let name: string;
  try {
    name = nameDecoder.decode(nameBytes);
  } catch {
    return badName(lossyDecoder.decode(nameBytes), "notUtf8");
  }
  const refusal = recordRefusal(name, fields);
  if (refusal !== null) {
    return refusal;
  }
  const directory = name.endsWith("/");
  const path = directory ? name.slice(0, -1) : name;
  const { flags, method, crc, compressedSize, size, localOffset } = fields;
  return {
    ok: true,
    entry: { path, nameBytes, directory, flags, method, crc, compressedSize, size, localOffset },
    next,
  };
}

function recordRefusal(name: string, fields: RecordFields): ReviewSourceFailure | null {
  const { compressedSize, size, localOffset, diskStart } = fields;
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
  const reason = badNameReason(directory ? name.slice(0, -1) : name);
  if (reason !== null) {
    return badName(name, reason);
  }
  return entryKindRefusal(shownName(name), directory, fields);
}

function entryKindRefusal(
  shown: string,
  directory: boolean,
  { flags, external, method }: RecordFields,
): ReviewSourceFailure | null {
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
  return null;
}

function badName(name: string, reason: BadNameReason): ReviewSourceFailure {
  return { ok: false, code: "badEntryName", name: shownName(name), reason };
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
