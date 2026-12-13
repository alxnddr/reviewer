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

// A zipped review, read in memory and written deterministically. Pure over bytes: the caller reads
// the file (under the size cap) and writes the result; nothing here touches the disk, and an entry
// name is only ever looked up in the folder grammar, never joined to a path, so a name like
// `../../.ssh/x` cannot reach anything (it is refused anyway, because Archive Utility would read
// it differently from this reader).
//
// The container is parsed here, by hand, from the central directory; `fflate` only inflates and,
// on the way out, writes. Parsing it here is what lets every check happen before a byte is
// inflated: the entry count from the end record, each entry's name, flags, method and mode from
// its directory record, each entry's local header against that record, and the sum of declared
// sizes. fflate's `unzipSync` would not do: it returns an object keyed by name, so a second entry
// of one name silently replaces the first; it inflates each entry whole, with no count to stop at;
// and its filter sees neither the encryption flag nor the mode.
//
// The work is bounded by the input. Every entry's local region (header, name, extra, data, data
// descriptor) must lie before the central directory and overlap no other entry's, so the
// compressed bytes inflated sum to at most the file's size; without that, entries whose data runs
// on through one shared stretch (David Fifield's overlapping zip bomb) make one 31 MiB file cost
// minutes of inflating. Each entry is inflated through fflate's streaming `Inflate` in pushes of
// `INFLATE_CHUNK` and stopped as soon as it passes its own declared size, so the output sums to at
// most the declared sizes, which are capped before anything is inflated. A push inflates to at
// most about a thousand times its input (deflate's ceiling), so a lying entry costs a few MiB.
//
// What a tool that extracts the zip would make of it must be what is read here. So the local
// header must agree with the directory record (Archive Utility's `ditto`, `unzip` and `bsdtar`
// take sizes from one or the other), the inflated bytes must have the declared CRC-32, two names
// one file on a Mac's volume are refused, and so is any entry whose mode is not a plain file or
// folder, whatever host the zip says made it (`ditto` makes a symlink from the mode alone).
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
//
// One zip a Mac extracts is refused, knowingly: bsdtar writing to a pipe (`bsdtar -cf - --format
// zip … | cat > x.zip`) pads the file past its end record to a 10,240-byte block, and the end
// record is only looked for where its comment reaches the last byte (`endRecordAt`). It answers
// `notAZip/noEndRecord`. Nobody makes a review zip that way, and accepting trailing bytes would
// bring back the ambiguity the exact fit settles: a comment holding the end signature.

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

const DESCRIPTOR_SIGNATURE = 0x08_07_4b_50;
/** A data descriptor's CRC, compressed size and size, after its optional signature. */
const DESCRIPTOR_FIELDS_BYTES = 12;
const SIGNATURE_BYTES = 4;

const FLAG_ENCRYPTED = 0x1;
/** The sizes and CRC follow the data, in a data descriptor, and the local header may hold zeros. */
const FLAG_DESCRIPTOR = 0x8;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
/** The "version made by" host every entry `zipReview` writes carries. */
const HOST_UNIX = 3;
const MODE_TYPE_MASK = 0o170_000;
const TYPE_SYMLINK = 0o120_000;
const TYPE_FILE = 0o100_000;
const TYPE_DIRECTORY = 0o040_000;
/** No type at all: what a zip from a host that keeps no Unix mode has in the high half. */
const TYPE_NONE = 0;
const MODE_FILE = TYPE_FILE | 0o644;
const MODE_DIRECTORY = TYPE_DIRECTORY | 0o755;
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
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
};

/** An entry whose local header agrees with its record, and where its compressed bytes start. */
type Located = Entry & { dataStart: number };

/** A file entry and the root-relative path it is read as. */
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
  // The type is read whatever the host byte says: `ditto` makes a symlink from a link mode under
  // hosts that keep no Unix mode (MS-DOS, NTFS, BeOS…) as readily as under Unix.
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

/** The folder names a review's root may hold, which a zip of the root's contents has at its top
 * beside (or instead of) the root's own files. */
const ROOT_FOLDERS: ReadonlySet<string> = new Set(["layers", "findings"]);

type Placement = { ok: true; files: Placed[] } | ReviewSourceFailure;

/** Each file entry's root-relative path: duplicates refused, what Finder adds left out, and the
 * one top folder taken off when every entry sits under it. */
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

/** How a path is spelt in the zip, and whether it is a folder there (a directory entry, or the
 * folder a deeper entry's name implies). */
type Spelling = { path: string; folder: boolean };

/** The first path in `entries` that names, on a Mac's volume, a file or folder an earlier entry
 * already named another way; null when there is none.
 *
 * Compared without a directory's slash and by `sameFileKey`, and for every folder each name
 * implies as well as the name itself. The grammar is all lower-case ASCII, so no two names it reads
 * are one file on a Mac; but a zip holding two such spellings reads here as a different review
 * from the folder Archive Utility extracts from it. Two entries of one name (`findings/` and
 * `findingſ/`) keep one; two folders only their deeper names spell (`FINDINGS/005-x.md` beside
 * `findings/010-y.md`) are merged by `ditto` into one folder holding both, so a finding the reader
 * here left out arrives in the extracted review; and a file beside a folder of one name keeps
 * whichever comes first. A directory entry and the folder deeper names imply are one spelling when
 * they agree byte for byte. */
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

type Location = { ok: true; entries: Located[] } | ReviewSourceFailure;

/** Every entry's local header checked against its record, and its local region against the
 * others': regions may not overlap, and all of them lie before the central directory. Directory
 * entries and the ones Finder adds are never inflated, but they are checked too, because they are
 * in the file whatever this reader skips.
 *
 * The regions must also tile the file from its first byte to the central directory, with nothing
 * before, between or after them, as the directory must run exactly to the end record
 * (`readDirectory`). A byte no record accounts for is where a second zip can hide: two zips
 * concatenated read here by the last end record's directory, while `unzip` scans from the front
 * and extracts the other review, with only a warning about "extra bytes". Finder's Compress,
 * `ditto -c -k`, Info-ZIP's `zip` (to a file or a pipe) and `zipReview` all write the regions back
 * to back, so the rule costs no zip a person makes; a self-extracting stub or a prepended header is
 * refused with the same `strayBytes`. */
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

/** Where one entry's local region runs, from its header's offset to `end`, past the data and any
 * data descriptor. */
type Region = { path: string; start: number; end: number };

type LocalRegion = { dataStart: number; end: number } | "truncated" | "mismatch";

/** An entry's local region, which must lie before the central directory and name the same file,
 * with the same flags, method, CRC and sizes, as its directory record: a tool that reads the local
 * header (`ditto`, `unzip`, `bsdtar` on a pipe) would otherwise extract a different file from the
 * one read here. With a data descriptor any of the header's three values may be zero instead, and
 * the descriptor after the data must then hold the record's values exactly. */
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
  // Each field on its own: Info-ZIP writing to a pipe (`zip -r - x.reviewer | cat > x.zip`) fills
  // in the size and leaves the CRC and compressed size zero, and every extractor reads that.
  if (!local.every((value, index) => value === 0 || value === sums[index])) {
    return "mismatch";
  }
  const descriptor = descriptorBytes(view, dataEnd, directoryStart, sums);
  return descriptor === null ? "mismatch" : { dataStart, end: dataEnd + descriptor };
}

/** The length of the data descriptor at `at` holding `sums`, with or without its signature; null
 * when there is none that fits before the central directory. */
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

/** A raw deflate stream inflated in pushes of `INFLATE_CHUNK`, stopping as soon as the output
 * passes `limit`, the entry's declared size. */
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
  | { ok: false; code: "badEntryName"; name: string; reason: BadNameReason }
  | CapRefusal;

/** The one entry a written zip holds beyond a file's and a folder's each: its top folder. */
const TOP_FOLDER_ENTRIES = 1;

/** A review's files as a zip whose one top-level entry is `<rootName>/`, the shape Finder's
 * Compress gives a folder, so Archive Utility extracts exactly that folder. Deterministic: entries
 * sorted by name, a directory entry for every folder, one timestamp, one compression level, Unix
 * modes (0644 files, 0755 folders), so one review always zips to the same bytes. Refused when
 * `readZip` would refuse the result: past the entry count, the depth, or the byte cap, which the
 * zip's own size can pass when its files are under it but do not compress. */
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
