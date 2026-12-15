import { zipSync, type Zippable } from "fflate/browser";
import type { ReviewFiles } from "../../review-files/names";
import {
  badNameReason,
  byPath,
  foldersOf,
  REVIEW_MAX_BYTES,
  shownName,
  writeRefusal,
  type BadNameReason,
  type CapRefusal,
} from "./limits";
import { TYPE_DIRECTORY, TYPE_FILE } from "./zip-format";

const HOST_UNIX = 3;
const MODE_FILE = TYPE_FILE | 0o644;
const MODE_DIRECTORY = TYPE_DIRECTORY | 0o755;
const DOS_DIRECTORY = 0x10;

// fflate writes MS-DOS local time, so the date is built from local fields to be identical in every time zone.
const FIXED_MTIME = new Date(1980, 0, 1);

const LEVEL = 6;

type ZipWrite =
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
  const sorted = named.toSorted(([a], [b]) => byPath(a, b));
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
