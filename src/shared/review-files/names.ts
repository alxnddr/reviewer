import { MAX_LAYER_DEPTH } from "../layers";

// The names a review folder may hold, as a closed grammar, and the order they spell.
//
//   review.json                 written by rvw: refs, the reviewed commit, the digest
//   review.md                   the overview: title and verdict in front matter, body as text
//   patch.diff                  the embedded patch, byte for byte, when there is one
//   layers/NNN-slug.md          a layer
//   layers/NNN-slug/index.md    a layer with children: its own fields, beside its children
//   findings/NNN-slug.md        a comment: at, severity, tag in front matter, body as text
//   findings/NNN-slug.evidence.md, .postable.md   that comment's evidence and postable
//
// Order is the numeric prefix, compared as a number, so `1000-` follows `990-`; the slug is for
// the people and agents who read the folder, and neither is content. A name outside the grammar is
// an unknown file, refused when authoring and dropped and named when reading; it is never guessed
// at, because a guess is a field that moved without the author knowing. Dotfiles and `__MACOSX/`
// are ignored outright, because Finder writes `.DS_Store` into any folder it shows and Compress
// can add resource forks, and neither is anyone's content.
//
// Paths here are only ever looked up in this grammar, never joined to a real directory: the shells
// that read a folder or a zip own the disk (`shared/node/`, the CLI, main), and a name like `..`
// is simply not in the grammar.

/** Root-relative POSIX path (no leading folder, no `./`) → bytes: what every shell hands the core
 * and what `filesOfArtifact` hands a shell to write. */
export type ReviewFiles = ReadonlyMap<string, Uint8Array>;

export const REVIEW_JSON = "review.json";
export const REVIEW_MD = "review.md";
export const PATCH_DIFF = "patch.diff";
export const LAYERS_DIR = "layers";
export const FINDINGS_DIR = "findings";
export const INDEX_MD = "index.md";

/** A numbered name with no extension: a layer folder, or a file's stem. */
const STEM = /^[0-9]{3,}-[a-z0-9-]+$/u;
const LAYER_FILE = /^(?<stem>[0-9]{3,}-[a-z0-9-]+)\.md$/u;
const FINDING_FILE = /^(?<stem>[0-9]{3,}-[a-z0-9-]+)(?:\.(?<part>evidence|postable))?\.md$/u;

/** Which of a comment's three texts a finding file holds. */
export type FindingPart = "body" | "evidence" | "postable";

/** What a root-relative path is under the grammar.
 *
 * A layer is named by the folders above it (`folders`, top first) and its own stem, or `stem: null`
 * for an `index.md`, which is the last folder's own file. Its depth counts the top level as 1, as
 * `MAX_LAYER_DEPTH` does, so a path is `tooDeep` from its name alone, before anything is read or
 * nested. */
export type ReviewPath =
  | { kind: "reviewJson" }
  | { kind: "reviewMd" }
  | { kind: "patch" }
  | { kind: "layer"; folders: readonly string[]; stem: string | null }
  | { kind: "finding"; stem: string; part: FindingPart }
  | { kind: "tooDeep"; depth: number }
  | { kind: "ignored" }
  | { kind: "unknown" };

const IGNORED_TOP = "__MACOSX";

/** A dotfile or dot-folder: `.DS_Store`, `._x`. Not `.` or `..`, which are not names anyone's tool
 * writes into a folder and stay unknown. */
function isHidden(segment: string): boolean {
  return segment.startsWith(".") && segment !== "." && segment !== "..";
}

export function classifyPath(path: string): ReviewPath {
  const segments = path.split("/");
  if (segments[0] === IGNORED_TOP || segments.some((segment) => isHidden(segment))) {
    return { kind: "ignored" };
  }
  const [top, ...rest] = segments;
  if (rest.length === 0) {
    return rootFile(top);
  }
  if (top === FINDINGS_DIR) {
    return rest.length === 1 ? findingFile(rest[0] ?? "") : { kind: "unknown" };
  }
  return top === LAYERS_DIR ? layerFile(rest) : { kind: "unknown" };
}

function rootFile(name: string | undefined): ReviewPath {
  switch (name) {
    case REVIEW_JSON:
      return { kind: "reviewJson" };
    case REVIEW_MD:
      return { kind: "reviewMd" };
    case PATCH_DIFF:
      return { kind: "patch" };
    default:
      return { kind: "unknown" };
  }
}

function findingFile(name: string): ReviewPath {
  const match = FINDING_FILE.exec(name)?.groups;
  const stem = match?.["stem"];
  if (stem === undefined) {
    return { kind: "unknown" };
  }
  const part = match?.["part"];
  return {
    kind: "finding",
    stem,
    part: part === "evidence" || part === "postable" ? part : "body",
  };
}

function layerFile(rest: readonly string[]): ReviewPath {
  const folders = rest.slice(0, -1);
  const name = rest.at(-1) ?? "";
  if (!folders.every((folder) => STEM.test(folder))) {
    return { kind: "unknown" };
  }
  const stem = name === INDEX_MD ? null : LAYER_FILE.exec(name)?.groups?.["stem"];
  if (stem === undefined || (stem === null && folders.length === 0)) {
    return { kind: "unknown" };
  }
  const depth = stem === null ? folders.length : folders.length + 1;
  return depth > MAX_LAYER_DEPTH ? { kind: "tooDeep", depth } : { kind: "layer", folders, stem };
}

/** The digits of a numbered name, without leading zeros, so two prefixes compare as numbers by
 * length and then by text, with no parse that a 400-digit prefix could overflow. */
function prefixDigits(name: string): string {
  const digits = /^[0-9]+/u.exec(name)?.[0] ?? "";
  return digits.replace(/^0+(?=[0-9])/u, "");
}

/** Reading order of two numbered names in one folder: by prefix as a number, then by the whole
 * name, so equal prefixes (two people inserting at once) still give one order everywhere. */
export function byNumberedName(a: string, b: string): number {
  const left = prefixDigits(a);
  const right = prefixDigits(b);
  if (left.length !== right.length) {
    return left.length - right.length;
  }
  if (left !== right) {
    return left < right ? -1 : 1;
  }
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

/** Prefixes step by ten, so an author can put a file between two without renaming either. */
const PREFIX_STEP = 10;
const PREFIX_WIDTH = 3;

/** The longest slug a tool writes. Long enough to tell findings apart in a listing, short enough
 * that a name fits a terminal column beside its prefix. */
const MAX_SLUG_LENGTH = 48;

/** `text` as a slug: ASCII, lower case, runs of anything else as one `-`, cut to a listing's width.
 * Accents are folded first (`é` → `e`), so a French label keeps its words. */
function slugOf(text: string): string {
  return text
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036F]/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/u, "");
}

/** The prefix a tool gives the entry at 1-based `position` in its folder: position × 10,
 * zero-padded to three digits. It is also a finding's id wherever no file names it (a
 * `.reviewer.json`), so `rvw show` names the finding a later `rvw unpack` writes under it. */
export function numberedPrefix(position: number): string {
  return String(position * PREFIX_STEP).padStart(PREFIX_WIDTH, "0");
}

/** The numbered names a tool gives one folder's entries, in order: `numberedPrefix` of each
 * position, counted on from `after` entries already there, then the slug of each entry's text,
 * or `fallback` when the text has no ASCII letter or digit in it. A slug already taken among
 * these gets `-2`, `-3`, so `rvw` and an agent can name an entry by its slug alone.
 * Deterministic: the same texts always give the same names. */
export function numberedNames(texts: readonly string[], fallback: string, after = 0): string[] {
  const taken = new Set<string>();
  return texts.map((text, index) => {
    const base = slugOf(text) || fallback;
    let slug = base;
    for (let copy = 2; taken.has(slug); copy += 1) {
      slug = `${base}-${copy}`;
    }
    taken.add(slug);
    return `${numberedPrefix(after + index + 1)}-${slug}`;
  });
}

/** The 1-based position a numbered name's prefix stands for, rounded up, so the next free
 * position after a folder's entries is the largest of these. Null for a prefix too long to be a
 * position (`prefixDigits` compares those as text instead). */
export function prefixPosition(name: string): number | null {
  const value = Number(prefixDigits(name));
  return Number.isSafeInteger(value) ? Math.ceil(value / PREFIX_STEP) : null;
}

/** One numbered name: `prefix` zero-padded to three digits, then the slug of `text` (or
 * `fallback`), with `-2`, `-3` added while the slug is in `taken`: the spelling `rvw add`, which
 * names one entry among those already there, writes. */
export function numberedName(
  prefix: number,
  text: string,
  fallback: string,
  taken: ReadonlySet<string>,
): string {
  const base = slugOf(text) || fallback;
  let slug = base;
  for (let copy = 2; taken.has(slug); copy += 1) {
    slug = `${base}-${copy}`;
  }
  return `${String(prefix).padStart(PREFIX_WIDTH, "0")}-${slug}`;
}

/** A numbered name's slug: everything after its prefix and the `-`. */
export function slugOfName(name: string): string {
  return name.replace(/^[0-9]+-/u, "");
}

/** A numbered name's prefix as a number, or null when it has none or is too long to count — a
 * prefix nobody's tool writes, which an insertion then treats as leaving no room. */
export function prefixNumber(name: string): number | null {
  const digits = /^[0-9]+/u.exec(name)?.[0];
  if (digits === undefined) {
    return null;
  }
  const value = Number(digits);
  return Number.isSafeInteger(value) ? value : null;
}

/** Where a new entry goes among a folder's numbered `names` (in any order). */
export type Slot =
  | { ok: true; prefix: number }
  /** `after` is followed by `next` with no free number between their prefixes. */
  | { ok: false; after: string; next: string };

/** The prefix for a new entry: after the last entry, the next multiple of ten (`010` in an empty
 * folder, `040` after `035`); after `after`, the number halfway to the entry following it when
 * one lies between (`015` between `010` and `020`, `012` between `010` and `015`), else no slot.
 * Never a renumbering: a name an author or another agent already holds (`rvw add evidence 030`)
 * keeps meaning the entry it meant. */
export function slotAfter(names: readonly string[], after: string | null): Slot {
  const sorted = names.toSorted(byNumberedName);
  const last = sorted.at(-1);
  const anchor = after ?? last;
  const next = anchor === undefined ? undefined : sorted[sorted.indexOf(anchor) + 1];
  const from = anchor === undefined ? 0 : prefixNumber(anchor);
  if (next === undefined) {
    return from === null
      ? { ok: false, after: anchor ?? "", next: "" }
      : { ok: true, prefix: (Math.floor(from / PREFIX_STEP) + 1) * PREFIX_STEP };
  }
  const to = prefixNumber(next);
  if (from === null || to === null || to - from < 2) {
    return { ok: false, after: anchor ?? "", next };
  }
  return { ok: true, prefix: from + Math.floor((to - from) / 2) };
}
