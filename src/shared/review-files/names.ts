import { MAX_LAYER_DEPTH } from "../layers";

// The names a review folder may hold, as a closed grammar, and the order they spell.
//
//   review.json                 written by rvw: refs, the reviewed commit, the digest
//   review.md                   the overview: title, verdict, because, about in front matter,
//                               body as text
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

/** The stems of a folder's findings (`030-rerun-discards-edits`), one per body file among
 * `paths`: the names a new finding's id and slug must not take, and an id is looked up among. */
export function findingStems(paths: Iterable<string>): string[] {
  return [...paths].flatMap((path) => {
    const kind = classifyPath(path);
    return kind.kind === "finding" && kind.part === "body" ? [kind.stem] : [];
  });
}

/** A numbered name's prefix as it is written (`015` for `015-x`), or "" when it has none. A
 * finding's id is this prefix of its body file. */
export function namePrefix(name: string): string {
  return /^[0-9]+/u.exec(name)?.[0] ?? "";
}

/** The digits of a numbered name, without leading zeros, so two prefixes compare as numbers by
 * length and then by text, with no parse that a 400-digit prefix could overflow. */
function prefixDigits(name: string): string {
  return namePrefix(name).replace(/^0+(?=[0-9])/u, "");
}

/** Whether the bare id `id` (`030`, `30`, `015`) is `name`'s prefix as a number, so `10` names
 * `010-x` and `15` names `015-y`. False for an id that is not all digits. Compared as digits,
 * never parsed, so the id of an entry `rvw add layer --after` put halfway reads like any other. */
export function prefixIs(name: string, id: string): boolean {
  return /^[0-9]+$/u.test(id) && prefixDigits(name) === prefixDigits(id);
}

/** What an id names among a folder's entries. */
export type IdLookup<T> =
  | { kind: "one"; entry: T }
  | { kind: "none" }
  /** Two files share the prefix (two writers inserting at once): each is named whole. */
  | { kind: "many"; names: string[] };

/** The one reading of an id every verb takes one with: an entry's whole name
 * (`015-halfway-finding`), or a bare prefix compared as a number (`15`, `015`, `0015`). A whole
 * name always names one entry, so it is the way out when a prefix names two. */
export function lookupId<T>(
  entries: readonly T[],
  nameOf: (entry: T) => string,
  id: string,
): IdLookup<T> {
  const matches = entries.filter((entry) => {
    const name = nameOf(entry);
    return name === id || prefixIs(name, id);
  });
  const [only] = matches;
  if (only === undefined) {
    return { kind: "none" };
  }
  return matches.length === 1
    ? { kind: "one", entry: only }
    : { kind: "many", names: matches.map((entry) => nameOf(entry)) };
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

/** The prefix number of the entry at 1-based `position` in a folder a tool wrote whole. The one
 * place a position becomes a prefix: `numberedPrefix`, `numberedNames` and `slotAfter`'s next ten
 * all count through it. */
function positionPrefix(position: number): number {
  return position * PREFIX_STEP;
}

function prefixText(prefix: number): string {
  return String(prefix).padStart(PREFIX_WIDTH, "0");
}

/** The prefix a tool gives the entry at 1-based `position` in its folder: position × 10,
 * zero-padded to three digits. It is also a finding's id wherever no file names it (a
 * `.reviewer.json`), so `rvw show` names the finding a later `rvw unpack` writes under it. */
export function numberedPrefix(position: number): string {
  return prefixText(positionPrefix(position));
}

/** The slug a finding's name is made from: the first line of its body with words on it. */
export function findingNameText(body: string): string {
  return body.split("\n").find((line) => line.trim() !== "") ?? "";
}

/** The fallback slug for a layer whose label, or a finding whose first line, has no ASCII letter
 * or digit to make one from. */
export const FINDING_SLUG = "finding";
export const LAYER_SLUG = "layer";

/** One numbered name: `prefix` zero-padded to three digits, then the slug of `text` (or
 * `fallback`), with `-2`, `-3` added while the slug is in `taken`, so `rvw` and an agent can name
 * an entry by its slug alone. The one spelling every tool-written name has. */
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
  return `${prefixText(prefix)}-${slug}`;
}

/** Names for `texts`, one per entry, from `first` on in steps of ten, each slug numbered on past
 * `taken` and past the slugs named before it. */
function namesFrom(
  first: number,
  texts: readonly string[],
  fallback: string,
  taken: ReadonlySet<string>,
): string[] {
  const slugs = new Set(taken);
  return texts.map((text, index) => {
    const name = numberedName(first + index * PREFIX_STEP, text, fallback, slugs);
    slugs.add(slugOfName(name));
    return name;
  });
}

/** The numbered names a tool gives one folder's entries, in order: `numberedPrefix` of each
 * position, then the slug of each entry's text. Deterministic: the same texts always give the
 * same names. */
export function numberedNames(texts: readonly string[], fallback: string): string[] {
  return namesFrom(positionPrefix(1), texts, fallback, new Set());
}

/** A numbered name's slug: everything after its prefix and the `-`. */
export function slugOfName(name: string): string {
  return name.replace(/^[0-9]+-/u, "");
}

/** A numbered name's prefix as a number, or null when it has none or is too long to count — a
 * prefix nobody's tool writes, which an insertion then treats as leaving no room. */
export function prefixNumber(name: string): number | null {
  const digits = namePrefix(name);
  if (digits === "") {
    return null;
  }
  const value = Number(digits);
  return Number.isSafeInteger(value) ? value : null;
}

/** Where a new entry goes among a folder's numbered `names` (in any order). */
export type Slot =
  | { ok: true; prefix: number }
  /** `after` is followed by `next` with no free number between their prefixes; `next` is "" when
   * `after` is last and its prefix is too long to count past. */
  | { ok: false; after: string; next: string };

/** The prefix for a new entry: after the last entry, the next multiple of ten (`010` in an empty
 * folder, `020` after `015`, `040` after `035`); after `after`, the number halfway to the entry
 * following it when one lies between (`015` between `010` and `020`, `012` between `010` and
 * `015`), else no slot. Never a renumbering: a name an author or another agent already holds
 * (`rvw add evidence 030`) keeps meaning the entry it meant. */
export function slotAfter(names: readonly string[], after: string | null): Slot {
  const sorted = names.toSorted(byNumberedName);
  const last = sorted.at(-1);
  const anchor = after ?? last;
  const next = anchor === undefined ? undefined : sorted[sorted.indexOf(anchor) + 1];
  const from = anchor === undefined ? 0 : prefixNumber(anchor);
  if (next === undefined) {
    return from === null
      ? { ok: false, after: anchor ?? "", next: "" }
      : { ok: true, prefix: positionPrefix(Math.floor(from / PREFIX_STEP) + 1) };
  }
  const to = prefixNumber(next);
  if (from === null || to === null || to - from < 2) {
    return { ok: false, after: anchor ?? "", next };
  }
  return { ok: true, prefix: from + Math.floor((to - from) / 2) };
}

/** What `appendedNames` gives: the new names, or the last entry no prefix can follow. */
export type Appended = { ok: true; names: string[] } | { ok: false; after: string };

/** Names for `texts` appended after a folder's `names`: the first at `slotAfter`'s slot after the
 * last, the rest ten apart, each slug numbered on past the folder's own. The one way `rvw add
 * finding` (one text) and `rvw carry --into` (many) name what they add, so the same draft gives
 * both the same next id, and adding one at a time names exactly what adding all at once does. */
export function appendedNames(
  names: readonly string[],
  texts: readonly string[],
  fallback: string,
): Appended {
  const slot = slotAfter(names, null);
  if (!slot.ok) {
    return { ok: false, after: slot.after };
  }
  return {
    ok: true,
    names: namesFrom(slot.prefix, texts, fallback, new Set(names.map((name) => slugOfName(name)))),
  };
}
