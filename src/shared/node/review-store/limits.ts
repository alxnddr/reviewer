import { MAX_LAYER_DEPTH } from "../../layers";
import { withinOneLine } from "../../unshowable";

export const REVIEW_MAX_BYTES = 32 * 1024 * 1024;

export const MAX_REVIEW_ENTRIES = 10_000;

export const MAX_FOLDER_DEPTH = MAX_LAYER_DEPTH + 1;

const MAX_SHOWN_NAME = 80;

export function shownName(name: string): string {
  const clean = withinOneLine(name);
  return clean.length > MAX_SHOWN_NAME ? `${clean.slice(0, MAX_SHOWN_NAME)}…` : clean;
}

export type SizeMeasure = "onDisk" | "declared";

export type BadNameReason = "absolute" | "parent" | "backslash" | "nul" | "malformed" | "notUtf8";

export type ZipShapeReason = "noEndRecord" | "truncated" | "zip64" | "multiDisk" | "strayBytes";

export type CorruptReason = "headerMismatch" | "overlap" | "inflate" | "size" | "crc";

export type ReviewSourceFailure =
  | { ok: false; code: "wrongExtension" }
  | { ok: false; code: "notFound" }
  | { ok: false; code: "unreadable"; errno: string | null }
  | { ok: false; code: "wrongType" }
  | { ok: false; code: "tooLarge"; measure: SizeMeasure }
  | { ok: false; code: "tooManyEntries" }
  | { ok: false; code: "tooDeep"; name: string }
  | { ok: false; code: "symlinkInside"; name: string }
  | { ok: false; code: "specialFile"; name: string }
  | { ok: false; code: "changedWhileReading"; name: string }
  | { ok: false; code: "notAZip"; reason: ZipShapeReason }
  | { ok: false; code: "badEntryName"; name: string; reason: BadNameReason }
  | { ok: false; code: "duplicateEntry"; name: string }
  | { ok: false; code: "encryptedEntry"; name: string }
  | { ok: false; code: "unsupportedMethod"; name: string; method: number }
  | { ok: false; code: "corruptEntry"; name: string; reason: CorruptReason }
  | { ok: false; code: "manyTopFolders"; names: string[] };

export function badNameReason(name: string): BadNameReason | null {
  if (name.includes("\0")) {
    return "nul";
  }
  if (name.includes("\\")) {
    return "backslash";
  }
  if (name.startsWith("/") || /^[A-Za-z]:/u.test(name)) {
    return "absolute";
  }
  const segments = name.split("/");
  if (segments.includes("..")) {
    return "parent";
  }
  return segments.some((segment) => segment === "" || segment === ".") ? "malformed" : null;
}

// Approximates APFS's case- and normalization-insensitive name key; coarser is safe, finer is the bug.
export function sameFileKey(path: string): string {
  return path.normalize("NFKD").toLowerCase().toUpperCase().toLowerCase().normalize("NFKC");
}

export function foldedTwin(names: readonly string[]): string | null {
  const seen = new Set<string>();
  for (const name of names) {
    const key = sameFileKey(name);
    if (seen.has(key)) {
      return name;
    }
    seen.add(key);
  }
  return null;
}

export type CapRefusal =
  | { ok: false; code: "tooLarge"; measure: "onDisk" }
  | { ok: false; code: "tooManyEntries" }
  | { ok: false; code: "tooDeep"; name: string }
  | { ok: false; code: "duplicateEntry"; name: string };

export function foldersOf(paths: Iterable<string>): Set<string> {
  const folders = new Set<string>();
  for (const path of paths) {
    const segments = path.split("/");
    for (let length = 1; length < segments.length; length += 1) {
      folders.add(segments.slice(0, length).join("/"));
    }
  }
  return folders;
}

export function writeRefusal(
  files: ReadonlyMap<string, Uint8Array>,
  extraEntries: number,
): CapRefusal | null {
  const folders = foldersOf(files.keys());
  if (files.size + folders.size + extraEntries > MAX_REVIEW_ENTRIES) {
    return { ok: false, code: "tooManyEntries" };
  }
  const deep = [...folders].find((folder) => folder.split("/").length > MAX_FOLDER_DEPTH);
  if (deep !== undefined) {
    return { ok: false, code: "tooDeep", name: shownName(deep) };
  }
  const seen = new Set<string>();
  for (const path of [...folders, ...files.keys()]) {
    const key = sameFileKey(path);
    if (seen.has(key)) {
      return { ok: false, code: "duplicateEntry", name: shownName(path) };
    }
    seen.add(key);
  }
  let bytes = 0;
  for (const content of files.values()) {
    bytes += content.length;
  }
  return bytes > REVIEW_MAX_BYTES ? { ok: false, code: "tooLarge", measure: "onDisk" } : null;
}

export function byPath(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}
