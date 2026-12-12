import { Inflate, zipSync, type Zippable } from "fflate/browser";
import { classifyPath, type ReviewFiles } from "../../review-files/names";
import {
  badNameReason,
  byPath,
  MAX_FOLDER_DEPTH,
  MAX_REVIEW_ENTRIES,
  REVIEW_MAX_BYTES,
  shownName,
  type BadNameReason,
  type ReviewSourceFailure,
} from "./limits";

// A zipped review, read in memory and written deterministically. Pure over bytes: the caller reads
// the file (under the size cap) and writes the result; nothing here touches the disk, and an entry
// name is only ever looked up in the folder grammar, never joined to a path, so a name like
// `../../.ssh/x` cannot reach anything (it is refused anyway, because Archive Utility would read
// it differently from this reader).
//
// The container is parsed here, by hand, from the central directory; `fflate` only inflates and,
// on the way out, writes. Parsing it here is what lets every check happen before a byte is
// inflated: the entry count from the end record, each entry's name, flags, method and Unix mode
// from its directory record, and the sum of declared sizes. fflate's `unzipSync` would not do: it
// returns an object keyed by name, so a second entry of one name silently replaces the first; it
// inflates each entry whole, with no count to stop at; and its filter sees neither the encryption
// flag nor the host that says whether the attributes are a Unix mode. Inflating runs through
// fflate's streaming `Inflate` in small pushes with a running count instead, because a declared
// size is whatever the zip's writer chose to put there: a push of `INFLATE_CHUNK` compressed bytes
// inflates to at most about a thousand times that (deflate's ceiling), so the count stops a bomb
// within a few MiB of the cap.
//
// fflate is imported as `fflate/browser`, the same code as its node build without the
// `worker_threads` its node build loads for the asynchronous API (which nothing here calls, and
// which the CLI's builtin allow-list refuses); its browser build reaches a Worker only from that
// API too.
//
// What a zip may hold: files at its root, or every file under one top folder (what Finder's
// Compress and `ditto -c -k --keepParent` make of `x.reviewer/`), plus what Finder adds
// (`__MACOSX/`, `.DS_Store`), which is never inflated. Zip64 and multi-disk archives are refused
// rather than supported: a review is capped far below the sizes that need zip64, and no tool makes
// either from a folder this small.

const END_SIGNATURE = 0x06_05_4b_50;
const CENTRAL_SIGNATURE = 0x02_01_4b_50;
const LOCAL_SIGNATURE = 0x04_03_4b_50;
const END_RECORD_BYTES = 22;
const CENTRAL_RECORD_BYTES = 46;
const LOCAL_RECORD_BYTES = 30;
/** The end record sits behind a comment of at most this many bytes. */
const MAX_COMMENT_BYTES = 0xff_ff;
/** A 16- or 32-bit field holding all ones: the zip64 escape, meaning "see the zip64 record". */
const ESCAPE_16 = 0xff_ff;
const ESCAPE_32 = 0xff_ff_ff_ff;

const FLAG_ENCRYPTED = 0x1;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
/** Hosts in the "version made by" field whose external attributes carry a Unix mode. */
const HOST_UNIX = 3;
const HOST_DARWIN = 19;
const MODE_TYPE_MASK = 0o170_000;
const MODE_SYMLINK = 0o120_000;
const MODE_FILE = 0o100_644;
const MODE_DIRECTORY = 0o040_755;
/** The MS-DOS directory attribute, set beside the Unix mode on a directory entry. */
const DOS_DIRECTORY = 0x10;

/** Compressed bytes per push into the inflater: small enough that one push cannot inflate far past
 * the cap, large enough that a 32 MiB entry is not a million calls. */
const INFLATE_CHUNK = 4096;

/** One central-directory record, checked: `path` is its name without a directory's slash. */
type Entry = {
  path: string;
  nameBytes: Uint8Array;
  directory: boolean;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
};

/** A file entry and the root-relative path it is read as. */
type Placed = { entry: Entry; path: string };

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
  const placed = placeEntries(directory.entries);
  if (!placed.ok) {
    return placed;
  }
  return inflateEntries(bytes, view, placed.files, directory.start);
}

/** The offset of the end-of-central-directory record: the last one whose comment runs exactly to
 * the end of the file, so a comment that happens to hold the signature is not taken for it. */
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
  return { ok: true, entries, start };
}

type DirectoryRecord = { ok: true; entry: Entry; next: number } | ReviewSourceFailure;

/** The central-directory record at `offset`, with every check its own fields allow. */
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
  const madeBy = view.getUint16(offset + 4, true);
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
    // The decoder's one failure is bytes that are not UTF-8.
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
  const host = madeBy >>> 8;
  const mode = external >>> 16;
  if ((host === HOST_UNIX || host === HOST_DARWIN) && (mode & MODE_TYPE_MASK) === MODE_SYMLINK) {
    return { ok: false, code: "symlinkInside", name: shown };
  }
  if (!directory && method !== METHOD_STORED && method !== METHOD_DEFLATE) {
    return { ok: false, code: "unsupportedMethod", name: shown, method };
  }
  return {
    ok: true,
    entry: { path, nameBytes, directory, method, crc, compressedSize, size, localOffset },
    next,
  };
}

function badName(name: string, reason: BadNameReason): ReviewSourceFailure {
  return { ok: false, code: "badEntryName", name: shownName(name), reason };
}

/** The folder names a review's root may hold, which a zip of the root's contents has at its top
 * beside (or instead of) the root's own files. */
const ROOT_FOLDERS: ReadonlySet<string> = new Set(["layers", "findings"]);

type Placement = { ok: true; files: Placed[] } | ReviewSourceFailure;

/** Each file entry's root-relative path: duplicates refused, what Finder adds left out, and the
 * one top folder taken off when every entry sits under it.
 *
 * Duplicates are compared without a directory's slash and without case. The grammar is all lower
 * case, so no two names it reads differ only in case; but on the file system a Mac formats by
 * default they are one file, so a zip holding both reads here as a different review from the
 * folder Archive Utility extracts from it, and the same goes for a file and a folder of one name. */
function placeEntries(entries: readonly Entry[]): Placement {
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = entry.path.toLowerCase();
    if (seen.has(key)) {
      return { ok: false, code: "duplicateEntry", name: shownName(entry.path) };
    }
    seen.add(key);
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

/** What to take off the front of every kept entry's path: `""` when the review's files sit at the
 * zip's root, `<top>/` when every entry sits under one folder; refused when entries sit under
 * several folders and none at the root, unless those are a root's own folders (a zip of a review
 * holding no `review.json`, which the core refuses with that sentence). */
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

function inflateEntries(
  bytes: Uint8Array,
  view: DataView,
  placed: readonly Placed[],
  directoryStart: number,
): ZipRead {
  const declared = placed.reduce((sum, { entry }) => sum + entry.size, 0);
  if (declared > REVIEW_MAX_BYTES) {
    return { ok: false, code: "tooLarge", measure: "declared" };
  }
  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (const { entry, path } of placed) {
    const shown = shownName(path);
    const data = entryData(bytes, view, entry, directoryStart);
    if (data === "truncated") {
      return { ok: false, code: "notAZip", reason: "truncated" };
    }
    if (data === "mismatch") {
      return { ok: false, code: "corruptEntry", name: shown, reason: "headerMismatch" };
    }
    const content =
      entry.method === METHOD_STORED ? data.slice() : inflateCapped(data, REVIEW_MAX_BYTES - total);
    if (content === "tooLarge") {
      return { ok: false, code: "tooLarge", measure: "inflated" };
    }
    if (content === "corrupt") {
      return { ok: false, code: "corruptEntry", name: shown, reason: "inflate" };
    }
    if (content.length !== entry.size) {
      return { ok: false, code: "corruptEntry", name: shown, reason: "size" };
    }
    if (crc32(content) !== entry.crc) {
      return { ok: false, code: "corruptEntry", name: shown, reason: "crc" };
    }
    total += content.length;
    files.set(path, content);
  }
  return { ok: true, files };
}

/** An entry's compressed bytes, found through its local header, which must name the same file
 * with the same method as its directory record: a tool that streams local headers (and some
 * extract that way) would otherwise see a different file from the one read here. */
function entryData(
  bytes: Uint8Array,
  view: DataView,
  entry: Entry,
  directoryStart: number,
): Uint8Array | "truncated" | "mismatch" {
  const offset = entry.localOffset;
  if (offset + LOCAL_RECORD_BYTES > directoryStart) {
    return "truncated";
  }
  if (view.getUint32(offset, true) !== LOCAL_SIGNATURE) {
    return "mismatch";
  }
  const method = view.getUint16(offset + 8, true);
  const nameLength = view.getUint16(offset + 26, true);
  const extraLength = view.getUint16(offset + 28, true);
  const nameStart = offset + LOCAL_RECORD_BYTES;
  const start = nameStart + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (end > directoryStart) {
    return "truncated";
  }
  const sameName = bytesEqual(bytes.subarray(nameStart, nameStart + nameLength), entry.nameBytes);
  return method === entry.method && sameName ? bytes.subarray(start, end) : "mismatch";
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** A raw deflate stream inflated in pushes of `INFLATE_CHUNK`, stopping as soon as the output
 * passes `limit`. */
function inflateCapped(data: Uint8Array, limit: number): Uint8Array | "tooLarge" | "corrupt" {
  const chunks: Uint8Array[] = [];
  // Written by the inflater's callback, which runs inside each `push`.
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
    // fflate throws on a stream that is not deflate or ends early; its message names no offset.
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

/** CRC-32 (IEEE 802.3, reflected, as zip and gzip use it), one table lookup per byte. */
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
  // `^` answers a signed 32-bit integer; the zip stores the CRC unsigned.
  const signed = crc ^ ALL_ONES;
  return signed < 0 ? signed + UINT32_RANGE : signed;
}

/** The timestamp every entry carries, so the same files zip to the same bytes on any day. A zip
 * stores local wall-clock fields (MS-DOS time), and fflate reads them off the `Date` in local
 * time, so the date is built from local fields too: midnight on 1 January 1980, the first moment
 * the format can say, is the same bytes in every time zone. */
const FIXED_MTIME = new Date(1980, 0, 1);

/** Deflate's level for every file entry: fflate's default, fixed here so it cannot drift with a
 * default. Directory entries are stored. */
const LEVEL = 6;

export type ZipWrite =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; code: "badEntryName"; name: string; reason: BadNameReason };

/** A review's files as a zip whose one top-level entry is `<rootName>/`, the shape Finder's
 * Compress gives a folder, so Archive Utility extracts exactly that folder. Deterministic: entries
 * sorted by name, a directory entry for every folder, one timestamp, one compression level, Unix
 * modes (0644 files, 0755 folders), so one review always zips to the same bytes. */
export function zipReview(files: ReviewFiles, rootName: string): ZipWrite {
  const rootReason = rootName.includes("/") ? "malformed" : badNameReason(rootName);
  if (rootReason !== null) {
    return { ok: false, code: "badEntryName", name: shownName(rootName), reason: rootReason };
  }
  const folders = new Set<string>([`${rootName}/`]);
  const entries: [string, Uint8Array][] = [];
  for (const [path, bytes] of files) {
    const reason = badNameReason(path);
    if (reason !== null) {
      return { ok: false, code: "badEntryName", name: shownName(path), reason };
    }
    const segments = path.split("/");
    for (let length = 1; length < segments.length; length += 1) {
      folders.add(`${rootName}/${segments.slice(0, length).join("/")}/`);
    }
    entries.push([`${rootName}/${path}`, bytes]);
  }
  const named: [string, Zippable[string]][] = [
    ...[...folders].map((name): [string, Zippable[string]] => [
      name,
      [new Uint8Array(0), { level: 0, attrs: (MODE_DIRECTORY << 16) | DOS_DIRECTORY }],
    ]),
    ...entries.map(([name, bytes]): [string, Zippable[string]] => [name, bytes]),
  ];
  const sorted = named.toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    ok: true,
    bytes: zipSync(Object.fromEntries(sorted), {
      level: LEVEL,
      mtime: FIXED_MTIME,
      os: HOST_UNIX,
      attrs: MODE_FILE << 16,
    }),
  };
}
