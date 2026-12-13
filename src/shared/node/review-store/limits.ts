import { MAX_LAYER_DEPTH } from "../../layers";
import { withinOneLine } from "../../unshowable";

// The caps a review on disk is held to before the pure core (`shared/review-files/`) sees a byte,
// and the closed set of refusals a shell answers with. A folder, a zip and a `.reviewer.json` are
// untrusted alike: a path from a drop, a dialog, argv or `rvw check` can name anything, and every
// bound here is checked before the work it bounds (a listing before it is walked, a declared size
// before anything is inflated, a running count while it is).
//
// Failures carry codes and the entry they are about, never a sentence: the sentence is composed at
// the edge that shows it (`cli/errors.ts`, main's open-failure messages). A name in a failure is
// someone else's text, so it is shown as `review-left-out.ts` shows a file it left out: cleaned of
// what is not text and bounded (`shownName`).

/** The byte cap on a review, as the app has always held a `.reviewer.json` to it: the sum of a
 * folder's files, a zip's own size, and the sum of a zip's declared sizes (each entry is stopped
 * once it inflates past its own, so that bounds what it inflates to). */
export const REVIEW_MAX_BYTES = 32 * 1024 * 1024;

/** The most entries a folder walk or a zip may hold, counted as they are met (files, folders, and
 * the ones read past: `.DS_Store`, a zip's directory entries). A large real review is 500 findings,
 * each with evidence and a postable beside it, so 1,500 files, plus a few hundred layer files and
 * folders, plus a `.DS_Store` per folder Finder has shown and a zip's entry per folder: about
 * 2,500. Four times that leaves room for a review twice as large and still keeps a hostile
 * listing to ten thousand `lstat` calls or central-directory records. */
export const MAX_REVIEW_ENTRIES = 10_000;

/** How deep a folder may nest below the review's root: `layers/` and then one folder per layer
 * level, `layers/010-a/…/050-e/index.md` being the deepest file the grammar reads. A deeper folder
 * holds only names the core would refuse, so the walk stops before descending into it, and a zip
 * entry is held to the same count from its name. */
export const MAX_FOLDER_DEPTH = MAX_LAYER_DEPTH + 1;

/** The longest name a failure shows, as `review-left-out.ts` bounds a file it left out. */
const MAX_SHOWN_NAME = 80;

/** Someone else's file name as a failure shows it: what is not text stripped, a line feed made a
 * space so the name cannot forge a line of the message it sits in, and cut to a line's length. */
export function shownName(name: string): string {
  const clean = withinOneLine(name);
  return clean.length > MAX_SHOWN_NAME ? `${clean.slice(0, MAX_SHOWN_NAME)}…` : clean;
}

/** Which cap a size broke: the bytes on disk (a folder's `lstat` sizes, a zip's or a JSON's own
 * size) or a zip's declared uncompressed sizes. An entry that inflates past what it declared is
 * `corruptEntry`, not a size: it lied. */
export type SizeMeasure = "onDisk" | "declared";

/** Why an entry's name is refused before it is looked up: names are only ever looked up in the
 * folder grammar, never joined to a path, and these are the shapes that would mean something else
 * to the tool that extracts the zip (Archive Utility, `unzip`) than to this reader. */
export type BadNameReason = "absolute" | "parent" | "backslash" | "nul" | "malformed" | "notUtf8";

/** Why a zip is not one this reader takes as a whole. `strayBytes`: bytes that no entry and no
 * directory record accounts for, before, between or after them, where a second zip that another
 * extractor would read can sit. */
export type ZipShapeReason = "noEndRecord" | "truncated" | "zip64" | "multiDisk" | "strayBytes";

/** Why one entry is refused: its local header (or data descriptor) disagrees with the central
 * directory, so a tool reading one and a tool reading the other would see different files; its
 * local region overlaps another entry's, so its bytes are inflated more than once; it would not
 * inflate; or what it inflated to is not the size or the CRC it declared. */
export type CorruptReason = "headerMismatch" | "overlap" | "inflate" | "size" | "crc";

/** Every way reading a review off disk can fail before the core reads it. `name` is shown text
 * (`shownName`), root-relative where the entry is inside the review. */
export type ReviewSourceFailure =
  | { ok: false; code: "wrongExtension" }
  | { ok: false; code: "notFound" }
  | { ok: false; code: "unreadable"; errno: string | null }
  /** A folder kind that is not a directory, or a zip or JSON that is not a regular file. */
  | { ok: false; code: "wrongType" }
  | { ok: false; code: "tooLarge"; measure: SizeMeasure }
  | { ok: false; code: "tooManyEntries" }
  | { ok: false; code: "tooDeep"; name: string }
  /** A symbolic link inside a folder, or a zip entry whose Unix mode says it is one. The review's
   * own path may be a link and is followed; nothing inside it is. */
  | { ok: false; code: "symlinkInside"; name: string }
  /** A FIFO, socket or device inside a folder, which a read could block on, or a zip entry whose
   * mode says it is one. */
  | { ok: false; code: "specialFile"; name: string }
  /** A file that grew between the walk's `lstat` and its read. */
  | { ok: false; code: "changedWhileReading"; name: string }
  | { ok: false; code: "notAZip"; reason: ZipShapeReason }
  | { ok: false; code: "badEntryName"; name: string; reason: BadNameReason }
  | { ok: false; code: "duplicateEntry"; name: string }
  | { ok: false; code: "encryptedEntry"; name: string }
  | { ok: false; code: "unsupportedMethod"; name: string; method: number }
  | { ok: false; code: "corruptEntry"; name: string; reason: CorruptReason }
  /** A zip whose entries sit under more than one top folder: two reviews, or none. */
  | { ok: false; code: "manyTopFolders"; names: string[] };

/** Why `name`, a root-relative path written with `/`, is not one the grammar may be asked about;
 * null when it may. A directory's trailing slash is the caller's to take off first. */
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

/** The name a Mac's default volume (APFS, case-insensitive and normalization-insensitive) would
 * store `path` under, or a coarser one: two paths with different keys are always two files there.
 * Coarser is safe, because a key that merges too much only refuses a zip holding two names no
 * review needs; finer is the bug, a zip read as one review and extracted as another.
 *
 * NFKD first, because it covers both of APFS's normalization (NFC and NFD are canonically
 * equivalent, and NFKD folds that equivalence) and compatibility letters like `ſ` (U+017F), which
 * APFS folds to `s` and `toLowerCase` keeps. Decomposed rather than composed, the way APFS
 * normalizes before it folds case: NFKC first left `ῼ̣` (U+1FFC U+0323) whole, the case steps
 * then turned its iota subscript into an iota standing before the dot below, while `Ω̣Ι` keeps the
 * iota after it, so one file there got two keys. Decomposing first puts the subscript after the
 * dot below by canonical order, and the case steps leave it there. Then lower, upper, lower: `toLowerCase` alone keeps `ſ`, `ß` and `ẞ` apart,
 * and one upper-lower round trip still maps `ẞ` to `ß` but `ß` to `ss`, while case folding takes
 * all three to one; a second lowering of the uppercased text lands both on `ss`. NFKC last,
 * because a case mapping can produce text that is not normalized. Checked against a
 * case-insensitive APFS volume, with no two names it calls distinct one file there, for every code
 * point with a case or a decomposition, all of the BMP, and each one's image under those
 * mappings; and for three samples of 30,000 random names of up to four code points drawn from the
 * letters and marks where these mappings disagree, each in five forms. A sample, not a proof, for
 * longer names. `hostile.test.ts` holds a few thousand single code points against the volume it
 * runs on. */
export function sameFileKey(path: string): string {
  return path.normalize("NFKD").toLowerCase().toUpperCase().toLowerCase().normalize("NFKC");
}

/** The first of `names`, the entries of one folder, that a Mac's volume would store as the same
 * file as an earlier one (`sameFileKey`); null when no two fold together. */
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

/** Why a writer refuses files: its own reader would refuse what it wrote. */
export type CapRefusal =
  | { ok: false; code: "tooLarge"; measure: "onDisk" }
  | { ok: false; code: "tooManyEntries" }
  | { ok: false; code: "tooDeep"; name: string }
  | { ok: false; code: "duplicateEntry"; name: string };

/** Every folder `paths` sit in, root-relative, the root itself left out: `layers/010-a/index.md`
 * gives `layers` and `layers/010-a`. */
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

/** Whether a reader would refuse `files` written out with `extraEntries` more entries than one per
 * file and folder (a zip's entry for its top folder): the entry count, the depth, two names one
 * file on a Mac, and the sum of sizes, each as the reader counts it. null when it would read
 * them. */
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

/** The order both shells hand the core its files in: by path, so what a read names as left out is
 * listed the same way whether the review was a folder or its zip. */
export function byPath(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}
