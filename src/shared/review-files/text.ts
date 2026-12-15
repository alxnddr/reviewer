import type { LineColumn, ReviewFileProblem } from "./problems";

const FENCE = "---";
const NEWLINE = "\n";
const CARRIAGE_RETURN = "\r";
const BYTE_ORDER_MARK = "\uFEFF";

export type TextKind = "markdown" | "json" | "patch";

export type DecodedText = { ok: true; text: string } | { ok: false; problem: ReviewFileProblem };

// ignoreBOM keeps a byte order mark in the text so it can be refused.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

function positionAt(text: string, offset: number): LineColumn {
  const before = text.slice(0, offset);
  const lastNewline = before.lastIndexOf(NEWLINE);
  return { line: before.split(NEWLINE).length, column: offset - lastNewline };
}

// Refuse, never normalize: a comment's fingerprint hashes these exact bytes.
export function decodeText(file: string, bytes: Uint8Array, kind: TextKind): DecodedText {
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    return { ok: false, problem: { file, line: 1, column: 1, kind: "notUtf8" } };
  }
  if (kind !== "patch" && text.startsWith(BYTE_ORDER_MARK)) {
    return { ok: false, problem: { file, line: 1, column: 1, kind: "byteOrderMark" } };
  }
  const carriageReturn = kind === "markdown" ? text.indexOf(CARRIAGE_RETURN) : -1;
  if (carriageReturn !== -1) {
    return {
      ok: false,
      problem: { file, ...positionAt(text, carriageReturn), kind: "carriageReturn" },
    };
  }
  return { ok: true, text };
}

const SURROGATE_MIN = 0xd8_00;
const SURROGATE_MAX = 0xdf_ff;

// A lone surrogate is written as invalid UTF-8 so the reader refuses the file instead of reading U+FFFD.
export function encodeText(text: string): Uint8Array {
  if (text.isWellFormed()) {
    return encoder.encode(text);
  }
  const bytes: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= SURROGATE_MIN && code <= SURROGATE_MAX) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(...encoder.encode(char));
    }
  }
  return Uint8Array.from(bytes);
}

export type SplitFile = { yaml: string; text: string; textLine: number };

export type SplitResult =
  | { ok: true; split: SplitFile }
  | { ok: false; problem: ReviewFileProblem };

export function splitFrontMatter(file: string, source: string): SplitResult {
  if (source !== FENCE && !source.startsWith(`${FENCE}${NEWLINE}`)) {
    return { ok: false, problem: { file, line: 1, column: 1, kind: "frontMatterMissing" } };
  }
  const yamlStart = FENCE.length + NEWLINE.length;
  let line = 2;
  for (let start = yamlStart; start <= source.length; line += 1) {
    const newline = source.indexOf(NEWLINE, start);
    const end = newline === -1 ? source.length : newline;
    if (source.slice(start, end) === FENCE) {
      const after = newline === -1 ? "" : source.slice(newline + 1);
      return {
        ok: true,
        split: {
          yaml: source.slice(yamlStart, start),
          text: withoutFinalNewline(after),
          textLine: line + 1,
        },
      };
    }
    if (newline === -1) {
      break;
    }
    start = newline + 1;
  }
  return { ok: false, problem: { file, line: 1, column: 1, kind: "frontMatterUnclosed" } };
}

export function withoutFinalNewline(text: string): string {
  return text.endsWith(NEWLINE) ? text.slice(0, -NEWLINE.length) : text;
}

export function markdownFile(yaml: string, text: string | undefined): string {
  const head = `${FENCE}${NEWLINE}${yaml}${FENCE}${NEWLINE}`;
  return text === undefined ? head : `${head}${text}${NEWLINE}`;
}

export function wholeTextFile(text: string): string {
  return `${text}${NEWLINE}`;
}
