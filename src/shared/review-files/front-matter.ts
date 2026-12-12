import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  Scalar,
  stringify,
  type Document,
  type Node,
} from "yaml";
import type { LineColumn, ReviewFileProblem } from "./problems";

// Front matter: the strict, structured half of a review folder's markdown files, read with the
// `yaml` package under the **failsafe** schema, so every scalar is the string a person wrote:
// `label: 2024`, `label: true` and `label: null` are those words, and zod (`read.ts`) reads each
// key from strings (`skim: true` is the one spelling of the literal, severity, tag and verdict
// their enums). The core schema was the first choice and turns those labels into a number, a
// boolean and a null an author never meant.
//
// The document is walked node by node and never handed to `toJS`, for three reasons: positions
// stay attached for located problems, `toJS` throws on an alias it cannot resolve where a walk
// reports it, and every rule below is a property of a node:
//
// - **No comments.** YAML drops a comment without a word, and in front matter that means data:
//   `- a.ts:1-2 | fixes #12` silently loses ` #12` from the note, `title: Fix #12` loses the
//   number. So a comment anywhere is refused, with the advice to quote.
// - **No anchors or aliases, and no tag but failsafe's own.** Each value is written out; nothing
//   expands into something the file does not say, and no alias bomb gets a chance to. A tag the
//   failsafe schema does not know (`!foo`, `!!js/function`, `!!int`) is refused; its own `!!str`,
//   `!!seq` and `!!map` resolve as the untagged value would and are let through, since they change
//   nothing a reader sees.
// - **No document markers.** A `--- ` line (a trailing blank, which no fence matches) or a `...`
//   line inside front matter would end the document there and hide every key after it.
// - **Duplicate keys** are refused at the second key, located. Counted here over the top-level map
//   with a set, not by YAML's `uniqueKeys`, whose check compares every key with every earlier one:
//   40,000 keys took 7.5 s with it and 0.13 s without (measured on yaml 2.9.0). Only the top
//   level needs it: a value that is a mapping is refused anyway.
// - A value is text, or for `ranges` a list of texts. A list item that reads as a mapping is the
//   trap the proposal's own example fell into (a note holding `: `), and gets its own advice:
//   write `ranges: |`, the block form tools always write (`rangesYaml`).
// - Only a key the caller knows has its value read. Any other key is handed back by name and
//   position alone (`unknownKeys`), whatever its value is, so a tolerant read can drop it and name
//   it: a newer build's key holding a mapping must cost the key, not the file. The rules above
//   that are about the document, not a value (comments, anchors, tags, markers, duplicate keys),
//   still hold under every key.
//
// Tools write front matter that this reader reads back to the same strings, and no comment ever:
// a value is written plain when YAML reads the plain form back as the same string, and
// double-quoted otherwise (`yamlScalar`). `yaml`'s own `stringify` picks block scalars for some
// strings and loses the spaces in `" \n"` (measured), so it is only ever asked for a double-quoted
// scalar in JSON's style, which escapes losslessly and stays on one line.

/** The file line front matter starts on: the line after the opening `---`. */
const FRONT_MATTER_FIRST_LINE = 2;

/** A front-matter value: a text, with the file position of each of its lines (a `ranges: |` block
 * puts each item on a line of its own; any other text puts every line at the value's start), or a
 * list of texts, each with its position. */
export type FrontMatterValue = FrontMatterText | FrontMatterList;
export type FrontMatterText = { kind: "text"; value: string; lines: readonly LineColumn[] };
export type FrontMatterList = { kind: "list"; items: readonly FrontMatterItem[] };

export type FrontMatterItem = { value: string; at: LineColumn };

export type FrontMatterEntry = { key: string; at: LineColumn; value: FrontMatterValue };

/** The keys of one file's front matter, in the order written. */
export type FrontMatter = ReadonlyMap<string, FrontMatterEntry>;

/** A key the caller does not know, where it was written. Its value was never read. */
export type UnknownKey = { key: string; at: LineColumn };

export type FrontMatterRead =
  | { ok: true; entries: FrontMatter; unknownKeys: readonly UnknownKey[] }
  | { ok: false; problems: ReviewFileProblem[] };

const YAML_OPTIONS = {
  schema: "failsafe",
  uniqueKeys: false,
  prettyErrors: false,
  // Not `warn`: the node build reports a warning through `process.emitWarning`, onto rvw's
  // stderr, and every warning is read off the document and refused here instead. Not `silent`
  // either, which also drops `parseDocument`'s MULTIPLE_DOCS error and hands back the first
  // document alone, so every key after a `--- ` line (a trailing blank, which no fence matches)
  // vanished without a problem.
  logLevel: "error",
} as const;

const TAG_RESOLVE_FAILED = "TAG_RESOLVE_FAILED";
const MULTIPLE_DOCS = "MULTIPLE_DOCS";

/** What `walk` collects: the problems found, in source order. */
type Problems = ReviewFileProblem[];

/** One file's front matter, read: `yaml` is the source between the fences of `file`, and `known`
 * the keys whose values are read; every other key comes back in `unknownKeys`. */
export function readFrontMatter(
  file: string,
  yaml: string,
  known: ReadonlySet<string>,
): FrontMatterRead {
  const counter = new LineCounter();
  const document = parseDocument(yaml, { ...YAML_OPTIONS, lineCounter: counter });
  const at = (offset: number): LineColumn => {
    const { line, col } = counter.linePos(offset);
    return { line: line + FRONT_MATTER_FIRST_LINE - 1, column: col };
  };
  const problems = documentProblems(file, yaml, document, at);
  if (problems.length > 0) {
    return { ok: false, problems };
  }
  const contents = document.contents;
  if (contents === null) {
    return { ok: true, entries: new Map(), unknownKeys: [] };
  }
  if (!isMap(contents)) {
    return { ok: false, problems: [{ file, ...at(contents.range[0]), kind: "frontMatterNotMap" }] };
  }
  // Split once for every block scalar's line positions (`textLines`); split per scalar, 20,000
  // literal-block keys took 15.5 s.
  const sourceLines = yaml.split("\n");
  const entries = new Map<string, FrontMatterEntry>();
  const unknownKeys: UnknownKey[] = [];
  // Apart from `entries`, which leaves out a key whose value was refused and every unknown key.
  const seen = new Set<string>();
  for (const pair of contents.items) {
    const keyNode = pair.key;
    if (!isScalar(keyNode) || typeof keyNode.value !== "string") {
      problems.push({ file, ...at(nodeStart(keyNode)), kind: "frontMatterNotMap" });
      continue;
    }
    const key = keyNode.value;
    const keyStart = at(keyNode.range?.[0] ?? 0);
    if (seen.has(key)) {
      problems.push({ file, ...keyStart, kind: "duplicateKey", key });
      continue;
    }
    seen.add(key);
    if (!known.has(key)) {
      unknownKeys.push({ key, at: keyStart });
      continue;
    }
    const value = readValue(file, key, pair.value, sourceLines, at, problems);
    if (value !== null) {
      entries.set(key, { key, at: keyStart, value });
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, entries, unknownKeys };
}

function nodeStart(node: unknown): number {
  return isScalar(node) || isMap(node) || isSeq(node) || isAlias(node) ? (node.range?.[0] ?? 0) : 0;
}

/** YAML's own errors and warnings and any document marker, then the rules this format adds over
 * every node. */
function documentProblems(
  file: string,
  yaml: string,
  document: Document.Parsed,
  at: (offset: number) => LineColumn,
): Problems {
  const problems: Problems = [];
  for (const error of document.errors) {
    const [start] = error.pos;
    if (error.code !== MULTIPLE_DOCS) {
      problems.push({ file, ...at(start), kind: "frontMatterInvalid", reason: error.message });
    } else if (!document.directives.docEnd) {
      // A second document starts at a `---`; after a `...` it starts on any line, and the `...`
      // is the marker to point at, below.
      problems.push({ file, ...at(start), kind: "frontMatterDocument" });
    }
  }
  for (const warning of document.warnings) {
    const [start, end] = warning.pos;
    problems.push(
      warning.code === TAG_RESOLVE_FAILED
        ? { file, ...at(start), kind: "frontMatterTag", tag: yaml.slice(start, end) }
        : { file, ...at(start), kind: "frontMatterInvalid", reason: warning.message },
    );
  }
  // Front matter is one document between two fences, so a marker of its own is never needed: a
  // `--- ` opening it (or the `%YAML` directive that needs one) or a `...` ending it, which hides
  // whatever follows in a document of its own.
  if (document.directives.docStart === true) {
    problems.push({ file, ...at(document.range[0]), kind: "frontMatterDocument" });
  }
  if (document.directives.docEnd) {
    problems.push({ file, ...at(document.range[1]), kind: "frontMatterDocument" });
  }
  if (problems.length > 0) {
    return problems.toSorted(bySource);
  }
  if (document.commentBefore != null || document.comment != null) {
    problems.push({ file, ...at(0), kind: "frontMatterComment" });
  }
  const nodeProblems: Problems = [];
  walkNodes(document.contents, (node) => {
    const start = at(node.range?.[0] ?? 0);
    if (node.commentBefore != null || node.comment != null) {
      nodeProblems.push({ file, ...start, kind: "frontMatterComment" });
    }
    if (isAlias(node) || node.anchor !== undefined) {
      nodeProblems.push({ file, ...start, kind: "frontMatterAlias" });
    }
  });
  // The walk goes by a stack; the author reads top down.
  return [...problems, ...nodeProblems.toSorted(bySource)];
}

function bySource(a: LineColumn, b: LineColumn): number {
  return a.line - b.line || a.column - b.column;
}

/** Every node under `root`, keys included, depth-first. A loop over a stack: front matter is a
 * handful of keys, but a hostile file could nest a flow sequence ten thousand deep. */
function walkNodes(root: unknown, visit: (node: Node) => void): void {
  const pending: unknown[] = [root];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (isMap(next)) {
      visit(next);
      for (const pair of next.items) {
        pending.push(pair.value, pair.key);
      }
    } else if (isSeq(next)) {
      visit(next);
      // A loop, not a spread: spreading a sequence of a million items passes a million arguments.
      for (const item of next.items) {
        pending.push(item);
      }
    } else if (isScalar(next) || isAlias(next)) {
      visit(next);
    }
  }
}

function readValue(
  file: string,
  key: string,
  node: unknown,
  sourceLines: readonly string[],
  at: (offset: number) => LineColumn,
  problems: Problems,
): FrontMatterValue | null {
  if (node === null || node === undefined) {
    return { kind: "text", value: "", lines: [] };
  }
  if (isScalar(node) && typeof node.value === "string") {
    return { kind: "text", value: node.value, lines: textLines(node, node.value, sourceLines, at) };
  }
  if (!isSeq(node)) {
    problems.push({ file, ...at(nodeStart(node)), kind: "valueNotText", key });
    return null;
  }
  const items: FrontMatterItem[] = [];
  for (const item of node.items) {
    const itemAt = at(nodeStart(item));
    if (isScalar(item) && typeof item.value === "string") {
      items.push({ value: item.value, at: itemAt });
    } else if (isMap(item)) {
      problems.push({ file, ...itemAt, kind: "rangesItemMapping" });
    } else {
      problems.push({ file, ...itemAt, kind: "valueNotText", key });
    }
  }
  return { kind: "list", items };
}

/** The file position of each line of a scalar's value. A literal block (`|`) keeps its lines one
 * for one, starting on the line after its header, each at its own indentation; every other scalar
 * is located at its start, because folding has already joined its lines. `sourceLines` is the
 * front matter split at line feeds. */
function textLines(
  node: Scalar,
  value: string,
  sourceLines: readonly string[],
  at: (offset: number) => LineColumn,
): LineColumn[] {
  const start = at(node.range?.[0] ?? 0);
  const count = value.split("\n").length;
  if (node.type !== Scalar.BLOCK_LITERAL) {
    return Array.from({ length: count }, () => start);
  }
  return Array.from({ length: count }, (_, index) => {
    const line = start.line + 1 + index;
    const text = sourceLines[line - FRONT_MATTER_FIRST_LINE] ?? "";
    return { line, column: text.length - text.trimStart().length + 1 };
  });
}

/** The one key `readsBackPlain` writes and reads back. */
const PROBE_KEYS: ReadonlySet<string> = new Set(["k"]);

/** `value` as a YAML scalar this reader reads back as exactly `value`. */
export function yamlScalar(value: string): string {
  if (readsBackPlain(value)) {
    return value;
  }
  const quoted = new Scalar(value);
  quoted.type = Scalar.QUOTE_DOUBLE;
  // As JSON writes a string: one line, every line break escaped. YAML's own double-quoted style
  // folds a value holding a newline over several lines, indented for where it stands, and here
  // the scalar is written apart from the line it ends up on.
  return stringify(quoted, { lineWidth: 0, doubleQuotedAsJSON: true }).replace(/\n$/u, "");
}

/** Whether `value` written plain after a key reads back as the same string, with nothing else: no
 * comment taken out of it, no indicator, no trimmed edge, one line. A carriage return or a lone
 * surrogate is always quoted, which escapes it: YAML would keep either in a plain scalar, and the
 * file's own decoding refuses both (`text.ts`). */
function readsBackPlain(value: string): boolean {
  if (value === "" || value.includes("\n") || value.includes("\r") || !value.isWellFormed()) {
    return false;
  }
  const read = readFrontMatter("", `k: ${value}\n`, PROBE_KEYS);
  if (!read.ok) {
    return false;
  }
  const entry = read.entries.get("k");
  return read.entries.size === 1 && entry?.value.kind === "text" && entry.value.value === value;
}

/** One `key: value` line per entry, in order; an undefined value writes no line. */
export function yamlLines(entries: readonly YamlEntry[]): string {
  return entries
    .filter((entry): entry is DefinedYamlEntry => entry[1] !== undefined)
    .map(([key, value]) => `${key}: ${yamlScalar(value)}\n`)
    .join("");
}

/** A front-matter key and its value, or undefined for a key the file leaves out. */
export type YamlEntry = readonly [key: string, value: string | undefined];
type DefinedYamlEntry = readonly [key: string, value: string];

/** Indentation of the items under `ranges:`. */
const ITEM_INDENT = "  ";

/** A character a literal block line cannot hold as itself: a line break, and the characters YAML
 * forbids in a stream (outside its printable set) or reads specially (the byte order mark). */
const NOT_IN_BLOCK =
  /[^\t\u0020-\u007E\u0085\u00A0-\uD7FF\uE000-\uFEFE\uFF00-\uFFFD\u{10000}-\u{10FFFF}]/u;

/** Spaces and tabs at either end of a line, which the block reader trims (`blockItems`). */
const LINE_EDGE_BLANKS = /^[ \t]+|[ \t]+$/gu;

/** Whether `item` can be one line of a `ranges: |` block and read back as itself. */
function fitsRangesBlock(item: string): boolean {
  return (
    item.length > 0 && !NOT_IN_BLOCK.test(item) && item.replaceAll(LINE_EDGE_BLANKS, "") === item
  );
}

/** The items of a `ranges: |` block: one per line, each trimmed of spaces and tabs at its ends
 * (an editor's trailing blanks are not part of a note), blank lines skipped. */
export function blockItems(value: FrontMatterText): FrontMatterItem[] {
  const lines = value.value.split("\n");
  return lines.flatMap((line, index) => {
    const item = line.replaceAll(LINE_EDGE_BLANKS, "");
    const at = value.lines[index];
    return item === "" || at === undefined ? [] : [{ value: item, at }];
  });
}

/** The `ranges` key with its items: a literal block, one item per line, when every item fits one
 * (the form an author writes, which keeps `: ` and ` #` in a note as they are), else a list of
 * double-quoted items, which hold any string. Nothing when there are no items. */
export function rangesYaml(items: readonly string[]): string {
  if (items.length === 0) {
    return "";
  }
  if (items.every((item) => fitsRangesBlock(item))) {
    return `ranges: |\n${items.map((item) => `${ITEM_INDENT}${item}\n`).join("")}`;
  }
  return `ranges:\n${items.map((item) => `${ITEM_INDENT}- ${yamlScalar(item)}\n`).join("")}`;
}
