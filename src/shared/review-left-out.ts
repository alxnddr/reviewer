import * as z from "zod";
import { withinOneLine } from "./unshowable";

const MAX_FIELDS_NAMED = 12;

const MAX_FIELD_NAME_LENGTH = 40;

const MAX_FILE_PATH_LENGTH = 80;

export const ReviewLeftOut = z.object({
  fields: z
    .array(
      z
        .string()
        .min(1)
        .max(MAX_FIELD_NAME_LENGTH + 1),
    )
    .max(MAX_FIELDS_NAMED),
  moreFields: z.number().int().nonnegative(),
  wholeFileRanges: z.number().int().nonnegative(),
  files: z
    .array(
      z
        .string()
        .min(1)
        .max(MAX_FILE_PATH_LENGTH + 1),
    )
    .max(MAX_FIELDS_NAMED)
    .optional(),
  moreFiles: z.number().int().nonnegative().optional(),
});
export type ReviewLeftOut = z.infer<typeof ReviewLeftOut>;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type UnknownKeys = { path: readonly PropertyKey[]; keys: readonly string[] };

type DropNode = { drop: Set<string>; next: Map<string, DropNode> };

function dropTree(unknown: readonly UnknownKeys[]): DropNode {
  const root: DropNode = { drop: new Set(), next: new Map() };
  for (const { path, keys } of unknown) {
    let node = root;
    for (const step of path) {
      const key = String(step);
      const child = node.next.get(key) ?? { drop: new Set(), next: new Map() };
      node.next.set(key, child);
      node = child;
    }
    for (const key of keys) {
      node.drop.add(key);
    }
  }
  return root;
}

export function withoutUnknownKeys(json: unknown, unknown: readonly UnknownKeys[]): unknown {
  const copyAlong = (value: unknown, node: DropNode): unknown => {
    if (Array.isArray(value)) {
      return value.map((item, index) => {
        const next = node.next.get(String(index));
        return next === undefined ? item : copyAlong(item, next);
      });
    }
    if (!isRecord(value)) {
      return value;
    }
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !node.drop.has(key))
        .map(([key, item]) => {
          const next = node.next.get(key);
          return [key, next === undefined ? item : copyAlong(item, next)];
        }),
    );
  };
  return copyAlong(json, dropTree(unknown));
}

export function droppedKeys(read: unknown, kept: unknown): string[] {
  const names: string[] = [];
  const walk = (from: unknown, to: unknown): void => {
    if (Array.isArray(from) && Array.isArray(to)) {
      from.forEach((item, index) => walk(item, to[index]));
      return;
    }
    if (!isRecord(from) || !isRecord(to)) {
      return;
    }
    for (const [key, value] of Object.entries(from)) {
      if (Object.hasOwn(to, key)) {
        walk(value, to[key]);
      } else {
        names.push(key);
      }
    }
  };
  walk(read, kept);
  return names;
}

function shownNames(names: readonly string[], maxLength: number): ShownNames {
  const shown = new Set<string>();
  let more = 0;
  for (const name of new Set(names)) {
    const clean = withinOneLine(name).trim();
    const bounded = clean.length > maxLength ? `${clean.slice(0, maxLength)}…` : clean;
    if (shown.has(bounded)) {
      continue;
    }
    if (bounded.length === 0 || shown.size === MAX_FIELDS_NAMED) {
      more += 1;
    } else {
      shown.add(bounded);
    }
  }
  return { shown: [...shown], more };
}

type ShownNames = { shown: string[]; more: number };

export function leftOutOf(
  names: readonly string[],
  wholeFileRanges: number,
  files: readonly string[] = [],
): ReviewLeftOut | null {
  const fields = shownNames(names, MAX_FIELD_NAME_LENGTH);
  const paths = shownNames(files, MAX_FILE_PATH_LENGTH);
  const nothing = fields.shown.length === 0 && fields.more === 0 && wholeFileRanges === 0;
  if (nothing && files.length === 0) {
    return null;
  }
  return {
    fields: fields.shown,
    moreFields: fields.more,
    wholeFileRanges,
    ...(files.length === 0 ? {} : { files: paths.shown, moreFiles: paths.more }),
  };
}
