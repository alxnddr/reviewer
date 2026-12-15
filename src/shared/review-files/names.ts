import { MAX_LAYER_DEPTH } from "../layers";

export type ReviewFiles = ReadonlyMap<string, Uint8Array>;

export const REVIEW_JSON = "review.json";
export const REVIEW_MD = "review.md";
export const PATCH_DIFF = "patch.diff";
export const LAYERS_DIR = "layers";
export const FINDINGS_DIR = "findings";
export const INDEX_MD = "index.md";

const STEM = /^[0-9]{3,}-[a-z0-9-]+$/u;
const LAYER_FILE = /^(?<stem>[0-9]{3,}-[a-z0-9-]+)\.md$/u;
const FINDING_FILE = /^(?<stem>[0-9]{3,}-[a-z0-9-]+)(?:\.(?<part>evidence|postable))?\.md$/u;

export type FindingPart = "body" | "evidence" | "postable";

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

export function findingStems(paths: Iterable<string>): string[] {
  return [...paths].flatMap((path) => {
    const kind = classifyPath(path);
    return kind.kind === "finding" && kind.part === "body" ? [kind.stem] : [];
  });
}

export function namePrefix(name: string): string {
  return /^[0-9]+/u.exec(name)?.[0] ?? "";
}

function prefixDigits(name: string): string {
  return namePrefix(name).replace(/^0+(?=[0-9])/u, "");
}

export function prefixIs(name: string, id: string): boolean {
  return /^[0-9]+$/u.test(id) && prefixDigits(name) === prefixDigits(id);
}

export type IdLookup<T> =
  | { kind: "one"; entry: T }
  | { kind: "none" }
  | { kind: "many"; names: string[] };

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

// Compared as digit strings, never parsed, so a 400-digit prefix cannot overflow.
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

const PREFIX_STEP = 10;
const PREFIX_WIDTH = 3;

const MAX_SLUG_LENGTH = 48;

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

function positionPrefix(position: number): number {
  return position * PREFIX_STEP;
}

function prefixText(prefix: number): string {
  return String(prefix).padStart(PREFIX_WIDTH, "0");
}

export function numberedPrefix(position: number): string {
  return prefixText(positionPrefix(position));
}

export function findingNameText(body: string): string {
  return body.split("\n").find((line) => line.trim() !== "") ?? "";
}

export const FINDING_SLUG = "finding";
export const LAYER_SLUG = "layer";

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

export function numberedNames(texts: readonly string[], fallback: string): string[] {
  return namesFrom(positionPrefix(1), texts, fallback, new Set());
}

export function slugOfName(name: string): string {
  return name.replace(/^[0-9]+-/u, "");
}

export function prefixNumber(name: string): number | null {
  const digits = namePrefix(name);
  if (digits === "") {
    return null;
  }
  const value = Number(digits);
  return Number.isSafeInteger(value) ? value : null;
}

export type Slot = { ok: true; prefix: number } | { ok: false; after: string; next: string };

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

export type Appended = { ok: true; names: string[] } | { ok: false; after: string };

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
