import type { LineColumn, ReviewFileProblem } from "./problems";

// A file's bytes as text, and a markdown file cut into its front matter and its text.
//
// **A field's text is a file's bytes.** `commentFingerprint` hashes a comment's `body` exactly, and
// the reader's marks and the posting record key on it, so the folder must give back the very
// string the artifact held. Three rules buy that, and each refuses rather than repairs, because a
// repair is a changed fingerprint nobody sees:
//
// - UTF-8, decoded with `fatal`, so a byte that is not UTF-8 is a problem and not a U+FFFD.
// - No carriage return in a markdown file. Normalizing CRLF would rewrite `body`; refusing tells
//   the author whose editor wrote it. `patch.diff` is exempt: a patch of a CRLF file carries CRs,
//   and it is bytes, compared byte for byte (`patchDiffers`).
// - No byte order mark at the start of a file. `ignoreBOM` keeps one in the decoded text so it can
//   be refused; the default decoder strips it silently.
//
// And one rule about the end of a text: exactly one final `\n` is removed when it is there, and
// tools write one back. So a file an editor saved with a final newline reads as the text without
// it, and a body that itself ends in `\n` is written with two and read back with its one.
//
// Front matter sits between a first line of exactly `---` and the next line of exactly `---`. Not
// trimmed, not `---` with trailing spaces: a fence is found by comparing whole lines, so nothing
// inside a value or a text can be taken for one by a looser reading.

const FENCE = "---";
const NEWLINE = "\n";
const CARRIAGE_RETURN = "\r";
const BYTE_ORDER_MARK = "\uFEFF";

/** What a file's bytes are read as, which decides the refusals that apply. */
export type TextKind = "markdown" | "json" | "patch";

export type DecodedText = { ok: true; text: string } | { ok: false; problem: ReviewFileProblem };

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

/** The 1-based line and column of `offset` in `text`. */
function positionAt(text: string, offset: number): LineColumn {
  const before = text.slice(0, offset);
  const lastNewline = before.lastIndexOf(NEWLINE);
  return { line: before.split(NEWLINE).length, column: offset - lastNewline };
}

export function decodeText(file: string, bytes: Uint8Array, kind: TextKind): DecodedText {
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    // The decoder's one failure is bytes that are not UTF-8; its message names no offset.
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

/** The first and last code unit of a UTF-16 surrogate, either half. */
const SURROGATE_MIN = 0xd8_00;
const SURROGATE_MAX = 0xdf_ff;

/** `text` as UTF-8. A string the artifact may hold but UTF-8 cannot, one with a lone surrogate
 * (valid JSON, valid zod), is written as the three bytes that would encode the surrogate, which
 * are not UTF-8: the reader's fatal decode then refuses the file. `TextEncoder` would write U+FFFD
 * instead, and the review would read back with a different body and no word said. */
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

/** A markdown file cut at its fences. `yaml` is the front matter's source, whose first line is the
 * file's second (`FRONT_MATTER_FIRST_LINE`); `text` is everything after the closing fence, with the
 * final newline rule applied, and `textLine` the file line it starts on. */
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

/** The text of a file read whole (an evidence or postable file), under the final newline rule. */
export function withoutFinalNewline(text: string): string {
  return text.endsWith(NEWLINE) ? text.slice(0, -NEWLINE.length) : text;
}

/** A markdown file as tools write it: the front matter between fences, then the text and the one
 * final newline the reader takes off. No text (a layer without a description) writes nothing after
 * the closing fence, which reads back as no text either way. */
export function markdownFile(yaml: string, text: string | undefined): string {
  const head = `${FENCE}${NEWLINE}${yaml}${FENCE}${NEWLINE}`;
  return text === undefined ? head : `${head}${text}${NEWLINE}`;
}

/** A file read whole, as tools write it: the text and one final newline. */
export function wholeTextFile(text: string): string {
  return `${text}${NEWLINE}`;
}
