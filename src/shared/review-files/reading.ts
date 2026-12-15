import type * as z from "zod";
import {
  readFrontMatter,
  type FrontMatter,
  type FrontMatterEntry,
  type FrontMatterRead,
} from "./front-matter";
import type { ReadMode, ReviewFileProblem, TextField } from "./problems";
import { decodeText, splitFrontMatter } from "./text";

export type TextLocation = { file: string; line: number };

export type FileLocations = ReadonlyMap<string, TextLocation>;

export type Reading = {
  mode: ReadMode;
  problems: ReviewFileProblem[];
  droppedKeys: string[];
  droppedFiles: string[];
  wholeFileRanges: number;
  locations: Map<string, TextLocation>;
};

export function newReading(mode: ReadMode): Reading {
  return {
    mode,
    problems: [],
    droppedKeys: [],
    droppedFiles: [],
    wholeFileRanges: 0,
    locations: new Map(),
  };
}

export function emptyText(file: string, line: number, field: TextField, reading: Reading): void {
  reading.problems.push({ file, line, column: 1, kind: "emptyText", field });
}

type MarkdownRead<T> = { fields: T; entries: FrontMatter; text: string; textLine: number };

export function readMarkdown<S extends z.ZodObject>(
  path: string,
  bytes: Uint8Array,
  keys: S,
  reading: Reading,
): MarkdownRead<z.output<S>> | null {
  const decoded = decodeText(path, bytes, "markdown");
  if (!decoded.ok) {
    reading.problems.push(decoded.problem);
    return null;
  }
  const split = splitFrontMatter(path, decoded.text);
  if (!split.ok) {
    reading.problems.push(split.problem);
    return null;
  }
  const frontMatter = readFrontMatter(path, split.split.yaml, new Set(Object.keys(keys.shape)));
  if (!frontMatter.ok) {
    reading.problems.push(...frontMatter.problems);
    return null;
  }
  const fields = readKeys(path, frontMatter, keys, reading);
  return fields === null
    ? null
    : {
        fields,
        entries: frontMatter.entries,
        text: split.split.text,
        textLine: split.split.textLine,
      };
}

function readKeys<S extends z.ZodObject>(
  path: string,
  frontMatter: Extract<FrontMatterRead, { ok: true }>,
  keys: S,
  reading: Reading,
): z.output<S> | null {
  const { entries, unknownKeys } = frontMatter;
  const record: Record<string, unknown> = {};
  for (const entry of entries.values()) {
    record[entry.key] =
      entry.value.kind === "text" ? entry.value.value : entry.value.items.map((item) => item.value);
  }
  for (const unknown of unknownKeys) {
    if (reading.mode === "strict") {
      reading.problems.push({ file: path, ...unknown.at, kind: "unknownKey", key: unknown.key });
    } else {
      reading.droppedKeys.push(unknown.key);
    }
  }
  const parsed = keys.safeParse(record);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      reading.problems.push(keyProblem(path, entries, issue));
    }
    return null;
  }
  return reading.mode === "strict" && unknownKeys.length > 0 ? null : parsed.data;
}

function keyProblem(
  path: string,
  entries: FrontMatter,
  issue: z.core.$ZodIssue,
): ReviewFileProblem {
  const key = String(issue.path[0] ?? "");
  const entry = entries.get(key);
  return entry === undefined
    ? { file: path, line: 1, column: 1, kind: "missingKey", key }
    : { file: path, ...entry.at, kind: "fieldInvalid", key, message: issue.message };
}

export function locate(reading: Reading, field: string, file: string, line: number): void {
  reading.locations.set(field, { file, line });
}

export function locateKey(
  reading: Reading,
  field: string,
  file: string,
  entry: FrontMatterEntry | undefined,
): void {
  if (entry !== undefined) {
    locate(reading, field, file, entry.at.line);
  }
}
