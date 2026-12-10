import * as z from "zod";
import { withoutUnshowable } from "./unshowable";

// What the app leaves out of an artifact it opens, and the JSON-level steps that decide it.
//
// Strictness is for authoring and reading is tolerant. `rvw emit` and `rvw check` refuse a key the
// review has no place for (the strict `ReviewArtifact`, `cli/draft-keys.ts`), because the author is
// the one party who can fix a typo. The app is not the author: the reader opening a file another
// build of rvw wrote cannot change it, and refusing the whole review over one field it cannot show
// left them with nothing (a file the guided build wrote answered "layers[0] — Unrecognized key:
// "focus"" in 0.6.0 and in every build up to this one). So the open path drops what this build
// does not know and opens the rest (`parseArtifactTolerantly` in `review.ts`). The reason the
// format refused instead of dropping was that a dropped field vanishes silently, so the drop is
// never silent: what was left out rides on the review (`ReviewLeftOut`) to a line on its overview.
//
// Everything here works on the parsed JSON before and after the schema, never on the schema's own
// types: the point is the part of a file the schema does not describe. Node-free and pure, so the
// renderer's export and the CLI's tests can import it with the rest of `shared/`.

/** How many field names the line on the overview lists. A file another build wrote leaves out a
 * handful (the guided build: `focus`, `visual`); a hand-made file could carry thousands of keys, so
 * past this they are counted, not named. */
const MAX_FIELDS_NAMED = 12;

/** The longest field name the line shows. A name is the file's own text, so it is bounded the way
 * `review.ts`'s `MAX_REASON_LENGTH` bounds the open-failure banner: an absurd key must not become
 * one unbreakable text node on the overview. No real field name comes close. */
const MAX_FIELD_NAME_LENGTH = 40;

/** What a read left out of an artifact, by kind:
 *
 * - `fields`: the names of the keys dropped, each once and in the order the file first has them,
 *   wherever they sat (`focus` on every layer is one name). The only technical words the reader
 *   sees, because they are the only words that say what is missing.
 * - `moreFields`: the rest, counted, past `MAX_FIELDS_NAMED` or when a name was nothing but
 *   unshowable characters.
 * - `wholeFileRanges`: layer ranges that name a file and no lines, which the guided build wrote
 *   for a file one chapter owned whole. This build's range is always lines on one side, and the
 *   diff that would turn a whole file into lines is not loaded when the file is read, so the range
 *   is left out and its file shows under the app's "Not covered by layers" chapter. Counted apart
 *   from `fields` because no key was dropped: a whole element was.
 *
 * Persisted on the session's `ReviewOrigin`, so it is parsed back from disk with these bounds. */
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
});
export type ReviewLeftOut = z.infer<typeof ReviewLeftOut>;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The keys that make a layer range a line range. A range with none of them is the guided
 * build's whole-file form (`{ file }`, or `{ file, note }`). */
const LINE_KEYS = ["side", "startLine", "endLine"] as const;

function isWholeFileRange(range: unknown): boolean {
  return (
    isRecord(range) &&
    typeof range.file === "string" &&
    LINE_KEYS.every((key) => !Object.hasOwn(range, key))
  );
}

/** A JSON document read as this build reads it, before the schema sees it: the shapes another
 * build wrote that this one reads differently from a dropped key, and what that cost. */
export type ReadShapes = { document: unknown; fields: string[]; wholeFileRanges: number };

/** The shapes the guided build of rvw wrote (tag `v0.7.0-experimental.1`) that are not an unknown
 * key, each turned into what this build reads. Everything else that build wrote is a key this one
 * does not know, which the schema reports and the caller drops.
 *
 * - The overview's `lede` and `steps`, which this build would otherwise drop silently (its
 *   overview is a plain `z.object`), are written into `body`, ahead of it: the lede as a paragraph
 *   and the steps as a numbered list, which is how the guided build drew them. They are the
 *   author's account of the change, the part of the overview a reader most needs, and both were
 *   already this build's markdown with the same file references, so nothing is invented. Dropping
 *   them and naming them on the line was the alternative, and it threw away the summary to keep
 *   the format pure.
 * - An overview with no `lede`, `steps` or `body` (the guided build allowed a bare title) has no
 *   text this build can show under its title, and `body` is required here. It is left out whole
 *   and named, and the review opens on its diff. Repeating the title as the body was the
 *   alternative, and it reads as a bug.
 * - A whole-file layer range is left out and counted (`ReviewLeftOut.wholeFileRanges`).
 *
 * New objects are built along the way and the input is left as it was, so the caller can compare
 * what it read with what the schema kept. */
export function readOtherBuildShapes(json: unknown): ReadShapes {
  if (!isRecord(json)) {
    return { document: json, fields: [], wholeFileRanges: 0 };
  }
  const fields: string[] = [];
  const counted = { wholeFileRanges: 0 };
  const read: JsonRecord = { ...json };

  if (isRecord(json.overview)) {
    const overview = overviewRead(json.overview);
    if (overview === null) {
      delete read.overview;
      fields.push("overview");
    } else {
      read.overview = overview;
    }
  }
  if (Array.isArray(json.layers)) {
    read.layers = layersRead(json.layers, counted);
  }
  return { document: read, fields, wholeFileRanges: counted.wholeFileRanges };
}

/** The overview with `lede` and `steps` written into `body`, the overview unchanged when it has
 * neither, or null when it has no text at all. A `lede` or `steps` of a shape the guided build
 * never wrote is left where it is, for the schema to drop and the line to name. */
function overviewRead(overview: JsonRecord): JsonRecord | null {
  const { lede, steps, body } = overview;
  const ledeText = typeof lede === "string" ? lede : null;
  const stepTexts =
    Array.isArray(steps) && steps.every((step) => typeof step === "string") ? steps : null;
  if (ledeText === null && stepTexts === null) {
    return body === undefined ? null : overview;
  }
  const parts = [
    ledeText,
    stepTexts?.map((step, index) => `${index + 1}. ${step}`).join("\n") ?? null,
    typeof body === "string" ? body : null,
  ].filter((part): part is string => part !== null && part.length > 0);
  const rest = Object.fromEntries(
    Object.entries(overview).filter(([key]) => key !== "lede" && key !== "steps"),
  );
  return parts.length === 0 ? null : { ...rest, body: parts.join("\n\n") };
}

function layersRead(layers: readonly unknown[], counted: { wholeFileRanges: number }): unknown[] {
  return layers.map((layer) => {
    if (!isRecord(layer)) {
      return layer;
    }
    const read: JsonRecord = { ...layer };
    if (Array.isArray(layer.ranges)) {
      const kept = layer.ranges.filter((range) => !isWholeFileRange(range));
      counted.wholeFileRanges += layer.ranges.length - kept.length;
      read.ranges = kept;
    }
    if (Array.isArray(layer.children)) {
      read.children = layersRead(layer.children, counted);
    }
    return read;
  });
}

/** Where an unknown key sat, as zod reports it in an `unrecognized_keys` issue. */
export type UnknownKeys = { path: readonly PropertyKey[]; keys: readonly string[] };

/** `json` with each of `unknown`'s keys removed at its path, as a new document. Built by copying
 * rather than with `structuredClone` and `delete`: a file may hold an own `__proto__` key, which
 * `JSON.parse` makes an ordinary property, and a copy through `Object.fromEntries` keeps it an
 * ordinary property where an assignment would set the prototype instead. */
export function withoutUnknownKeys(json: unknown, unknown: readonly UnknownKeys[]): unknown {
  const at = new Map<string, Set<string>>();
  for (const { path, keys } of unknown) {
    const where = pathKey(path);
    at.set(where, new Set([...(at.get(where) ?? []), ...keys]));
  }
  const copy = (value: unknown, path: readonly PropertyKey[]): unknown => {
    if (Array.isArray(value)) {
      return value.map((item, index) => copy(item, [...path, index]));
    }
    if (!isRecord(value)) {
      return value;
    }
    const dropped = at.get(pathKey(path));
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => dropped?.has(key) !== true)
        .map(([key, item]) => [key, copy(item, [...path, key])]),
    );
  };
  return copy(json, []);
}

/** A path as one string a map can key by. JSON, so `["a.b"]` and `["a", "b"]` stay two paths. */
function pathKey(path: readonly PropertyKey[]): string {
  return JSON.stringify(path.map(String));
}

/** Every key of `read` that did not reach `kept`, by name: walked side by side, so a key the
 * schema kept is followed down and a key it dropped is named once, without its contents. This is
 * the one count of what a plain `z.object` drops without a word (the overview's `visual`, a key on
 * a comment or a pull request) and of what the caller removed for a `strictObject`, so neither
 * kind can be missed. Arrays are compared item by item: no schema here drops or reorders items. */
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

/** The record of what a read left out, or null when it left out nothing. Names are cleaned the way
 * every other piece of someone else's text the app shows is (`unshowable.ts`), bounded, and listed
 * once each in first-seen order. */
export function leftOutOf(names: readonly string[], wholeFileRanges: number): ReviewLeftOut | null {
  const shown = new Set<string>();
  let moreFields = 0;
  for (const name of new Set(names)) {
    const clean = withoutUnshowable(name).trim();
    const bounded =
      clean.length > MAX_FIELD_NAME_LENGTH ? `${clean.slice(0, MAX_FIELD_NAME_LENGTH)}…` : clean;
    if (shown.has(bounded)) {
      continue;
    }
    if (bounded.length === 0 || shown.size === MAX_FIELDS_NAMED) {
      moreFields += 1;
    } else {
      shown.add(bounded);
    }
  }
  if (shown.size === 0 && moreFields === 0 && wholeFileRanges === 0) {
    return null;
  }
  return { fields: [...shown], moreFields, wholeFileRanges };
}
