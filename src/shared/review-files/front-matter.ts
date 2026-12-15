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

const FRONT_MATTER_FIRST_LINE = 2;

export type FrontMatterValue = FrontMatterText | FrontMatterList;
export type FrontMatterText = { kind: "text"; value: string; lines: readonly LineColumn[] };
export type FrontMatterList = { kind: "list"; items: readonly FrontMatterItem[] };

export type FrontMatterItem = { value: string; at: LineColumn };

export type FrontMatterEntry = { key: string; at: LineColumn; value: FrontMatterValue };

export type FrontMatter = ReadonlyMap<string, FrontMatterEntry>;

export type UnknownKey = { key: string; at: LineColumn };

export type FrontMatterRead =
  | { ok: true; entries: FrontMatter; unknownKeys: readonly UnknownKey[] }
  | { ok: false; problems: ReviewFileProblem[] };

const YAML_OPTIONS = {
  // failsafe: every scalar stays the string written, so "2024" and "true" are not a number and a boolean.
  schema: "failsafe",
  // yaml's uniqueKeys check is quadratic; duplicates are counted with a Set in readFrontMatter.
  uniqueKeys: false,
  prettyErrors: false,
  // "warn" would print through process.emitWarning onto rvw's stderr; "silent" also drops the MULTIPLE_DOCS error.
  logLevel: "error",
} as const;

const TAG_RESOLVE_FAILED = "TAG_RESOLVE_FAILED";
const MULTIPLE_DOCS = "MULTIPLE_DOCS";

type Problems = ReviewFileProblem[];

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
  const sourceLines = yaml.split("\n");
  const entries = new Map<string, FrontMatterEntry>();
  const unknownKeys: UnknownKey[] = [];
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
  if (document.directives.docStart === true) {
    problems.push({ file, ...at(document.range[0]), kind: "frontMatterDocument" });
  }
  if (document.directives.docEnd) {
    problems.push({ file, ...at(document.range[1]), kind: "frontMatterDocument" });
  }
  if (problems.length > 0) {
    return problems.toSorted(bySource);
  }
  // YAML drops a comment silently, so "fixes #12" in a note would lose "#12": refuse comments outright.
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
  return [...problems, ...nodeProblems.toSorted(bySource)];
}

function bySource(a: LineColumn, b: LineColumn): number {
  return a.line - b.line || a.column - b.column;
}

// A stack, not recursion: hostile front matter can nest a flow sequence thousands deep.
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

const PROBE_KEYS: ReadonlySet<string> = new Set(["k"]);

export function yamlScalar(value: string): string {
  if (readsBackPlain(value)) {
    return value;
  }
  const quoted = new Scalar(value);
  quoted.type = Scalar.QUOTE_DOUBLE;
  return stringify(quoted, { lineWidth: 0, doubleQuotedAsJSON: true }).replace(/\n$/u, "");
}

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

export function yamlLines(entries: readonly YamlEntry[]): string {
  return entries
    .filter((entry): entry is DefinedYamlEntry => entry[1] !== undefined)
    .map(([key, value]) => `${key}: ${yamlScalar(value)}\n`)
    .join("");
}

export type YamlEntry = readonly [key: string, value: string | undefined];
type DefinedYamlEntry = readonly [key: string, value: string];

const ITEM_INDENT = "  ";

const NOT_IN_BLOCK =
  /[^\t\u0020-\u007E\u0085\u00A0-\uD7FF\uE000-\uFEFE\uFF00-\uFFFD\u{10000}-\u{10FFFF}]/u;

const LINE_EDGE_BLANKS = /^[ \t]+|[ \t]+$/gu;

function fitsRangesBlock(item: string): boolean {
  return (
    item.length > 0 && !NOT_IN_BLOCK.test(item) && item.replaceAll(LINE_EDGE_BLANKS, "") === item
  );
}

export function blockItems(value: FrontMatterText): FrontMatterItem[] {
  const lines = value.value.split("\n");
  return lines.flatMap((line, index) => {
    const item = line.replaceAll(LINE_EDGE_BLANKS, "");
    const at = value.lines[index];
    return item === "" || at === undefined ? [] : [{ value: item, at }];
  });
}

export function rangesYaml(items: readonly string[]): string {
  if (items.length === 0) {
    return "";
  }
  if (items.every((item) => fitsRangesBlock(item))) {
    return `ranges: |\n${items.map((item) => `${ITEM_INDENT}${item}\n`).join("")}`;
  }
  return `ranges:\n${items.map((item) => `${ITEM_INDENT}- ${yamlScalar(item)}\n`).join("")}`;
}
