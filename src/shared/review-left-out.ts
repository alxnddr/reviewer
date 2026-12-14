import * as z from "zod";
import { withinOneLine } from "./unshowable";

// What the app leaves out of a review it opens, and the JSON-level steps that decide it.
//
// Strictness is for authoring and reading is tolerant. `rvw emit` and `rvw check` refuse a key the
// review has no place for, because the author is the one party who can fix a typo. The reader
// opening a review another build of rvw wrote cannot change it, so the open path drops what this
// build does not know and opens the rest (the folder reader's tolerant mode,
// `review-files/read.ts`). The drop is never silent: what was left out rides on the review
// (`ReviewLeftOut`) to a line the reader sees on opening it (`renderer/src/lib/left-out.ts`).
//
// Depth. A walk here follows the document only where the schema knows it (`droppedKeys` goes no
// deeper than what the schema kept, `withoutUnknownKeys` no deeper than a path zod reported), and
// the document it is handed is at most `review.ts`'s `MAX_DOCUMENT_DEPTH` deep.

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
 * - `wholeFileRanges`: a sealed review's layer ranges that name a file and no lines. A sealed
 *   range is always lines on one side, and the
 *   diff that would turn a whole file into lines is not loaded when the file is read, so the range
 *   is left out and its file shows under the app's "Not covered by layers" chapter. Counted apart
 *   from `fields` because no key was dropped: a whole element was.
 * - `files` and `moreFiles`: the files of a review folder (`shared/review-files/`) this build has
 *   no place for, by their path in the folder, named and counted as `fields` are. Optional, and
 *   absent when no file was left out, so every record persisted before folders existed is the
 *   same as it was; a build from before them drops the two keys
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
