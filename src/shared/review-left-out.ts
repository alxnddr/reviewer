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
// never silent: what was left out rides on the review (`ReviewLeftOut`) to a line the reader sees
// on opening it (`renderer/src/lib/left-out.ts` says where).
//
// Everything here works on the parsed JSON before and after the schema, never on the schema's own
// types: the point is the part of a file the schema does not describe. Node-free and pure, so the
// renderer's export and the CLI's tests can import it with the rest of `shared/`.
//
// Depth. A walk here follows the document only where the schema knows it (`droppedKeys` goes no
// deeper than what the schema kept, `withoutUnknownKeys` no deeper than a path zod reported,
// `layersRead` down `children`), never into the inside of a key it does not know, and the document
// it is handed is at most `review.ts`'s `MAX_DOCUMENT_DEPTH` deep, checked with a loop before the
// first walk. So none of them can recurse past that bound, however the file is shaped.

/** How many field names the line on the overview lists. A file another build wrote leaves out a
 * handful (the guided build: `focus`, `visual`); a hand-made file could carry thousands of keys, so
 * past this they are counted, not named. */
const MAX_FIELDS_NAMED = 12;

/** The longest field name the line shows. A name is the file's own text, so it is bounded the way
 * `review.ts`'s `MAX_REASON_LENGTH` bounds the open-failure banner: an absurd key must not become
 * one unbreakable text node on the overview. No real field name comes close. */
const MAX_FIELD_NAME_LENGTH = 40;

/** The longest file path the line shows, for the same reason as `MAX_FIELD_NAME_LENGTH`, and longer
 * because a path in a review folder (`layers/020-callers/010-setup.md`) is longer than a key. */
const MAX_FILE_PATH_LENGTH = 80;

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
 * - `files` and `moreFiles`: the files of a review folder (`shared/review-files/`) this build has
 *   no place for, by their path in the folder, named and counted as `fields` are. Optional, and
 *   absent when no file was left out, so a record a JSON read made, and every record persisted
 *   before folders existed, is the same as it was; a build from before them drops the two keys
 *   when it parses the origin, which costs the line its file names and nothing else.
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
    fields.push(...overview.unread);
    if (overview.read === null) {
      delete read.overview;
      fields.push("overview");
    } else {
      read.overview = overview.read;
    }
  }
  if (Array.isArray(json.layers)) {
    read.layers = layersRead(json.layers, counted);
  }
  return { document: read, fields, wholeFileRanges: counted.wholeFileRanges };
}

/** The overview as this build reads it (`read`, null when it is left out whole), and the keys
 * taken out of it without being read (`unread`), which the caller names. */
type OverviewRead = { read: JsonRecord | null; unread: string[] };

/** The overview with whichever of `lede` and `steps` has the guided build's shape written into
 * `body`.
 *
 * - When one of them is read, both keys leave the overview, and the other one, if the file has it
 *   in a shape the guided build never wrote (a `steps` that is not a list of strings beside a
 *   good `lede`), is returned in `unread`: it was not read, so it is named.
 * - When neither is read, the overview is passed on as it is. The schema's plain `z.object`
 *   drops a malformed `lede` or `steps` there, and `droppedKeys` names it; an overview with no
 *   `body` either is left out whole (`read` null), because `body` is required here.
 * - A `body` that is not a string is not folded in or replaced: the overview is passed on as it
 *   is, and the schema refuses the file over `body`, as it would without a `lede`. Writing the
 *   lede over it would drop the author's `body` with no name.
 * - Text that comes to nothing (an empty `lede`, no `steps` and no `body`) leaves the overview out
 *   whole, and the overview is the one name, whatever else it held. */
function overviewRead(overview: JsonRecord): OverviewRead {
  const { lede, steps, body } = overview;
  const ledeText = typeof lede === "string" ? lede : null;
  const stepTexts =
    Array.isArray(steps) && steps.every((step) => typeof step === "string") ? steps : null;
  const bodyText = typeof body === "string" ? body : null;
  if ((ledeText === null && stepTexts === null) || (body !== undefined && bodyText === null)) {
    return { read: body === undefined ? null : overview, unread: [] };
  }
  const unread = [
    ...(ledeText === null && Object.hasOwn(overview, "lede") ? ["lede"] : []),
    ...(stepTexts === null && Object.hasOwn(overview, "steps") ? ["steps"] : []),
  ];
  const parts = [
    ledeText,
    stepTexts?.map((step, index) => `${index + 1}. ${step}`).join("\n") ?? null,
    bodyText,
  ].filter((part): part is string => part !== null && part.length > 0);
  const rest = Object.fromEntries(
    Object.entries(overview).filter(([key]) => key !== "lede" && key !== "steps"),
  );
  return parts.length === 0
    ? { read: null, unread: [] }
    : { read: { ...rest, body: parts.join("\n\n") }, unread };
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

/** The reported paths as a tree: at each node, the keys to drop there and the steps that lead to
 * a deeper report. A step is a key or an array index, as a string, which is how both come back
 * out of `Object.entries`. */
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

/** `json` with each of `unknown`'s keys removed at its path and nowhere else, as a new document.
 *
 * Only the objects and arrays on a reported path are copied, each shallowly, and everything off
 * those paths is the input's own value, shared. So the work is the width of the objects along the
 * reported paths, and the depth it goes is the longest reported path, which zod only reports
 * inside keys the schema knows. A copy of the whole document was the first shape, and it recursed
 * as deep as the file went: an array nested 100000 deep under an unknown key overflowed the stack
 * and the open threw. The input itself is never changed; the caller compares it with what the
 * schema kept.
 *
 * Built with `Object.fromEntries` rather than an assignment: a file may hold an own `__proto__`
 * key, which `JSON.parse` makes an ordinary property, and `Object.fromEntries` keeps it one where
 * an assignment would set the copy's prototype instead. */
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

/** Names as the line shows them: each cleaned the way every other piece of someone else's text the
 * app shows is (`unshowable.ts`), bounded to `maxLength`, and listed once in first-seen order, at
 * most `MAX_FIELDS_NAMED` of them; the rest, and a name that was nothing but unshowable
 * characters, counted in `more`. */
function shownNames(names: readonly string[], maxLength: number): ShownNames {
  const shown = new Set<string>();
  let more = 0;
  for (const name of new Set(names)) {
    const clean = withoutUnshowable(name).trim();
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

/** The record of what a read left out, or null when it left out nothing: the keys dropped
 * (`names`), the whole-file ranges, and for a review folder the files it had no place for. */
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

/** Two records of what reads left out, as one: a legacy `.reviewer.json` is read twice, by the
 * tolerant JSON parse and then as the folder it converts to (`shared/node/review-store/read.ts`),
 * and the reader is owed both losses on one line. The names are shown once and bounded again,
 * which leaves an already bounded name as it was; the counts add. */
export function mergeLeftOut(
  a: ReviewLeftOut | null,
  b: ReviewLeftOut | null,
): ReviewLeftOut | null {
  if (a === null || b === null) {
    return a ?? b;
  }
  const fields = shownNames([...a.fields, ...b.fields], MAX_FIELD_NAME_LENGTH);
  const files = [...(a.files ?? []), ...(b.files ?? [])];
  const paths = shownNames(files, MAX_FILE_PATH_LENGTH);
  const moreFiles = paths.more + (a.moreFiles ?? 0) + (b.moreFiles ?? 0);
  return {
    fields: fields.shown,
    moreFields: fields.more + a.moreFields + b.moreFields,
    wholeFileRanges: a.wholeFileRanges + b.wholeFileRanges,
    ...(files.length === 0 && moreFiles === 0 ? {} : { files: paths.shown, moreFiles }),
  };
}
