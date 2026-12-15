import * as z from "zod";
import type { MermaidConfig } from "mermaid";
import { errorMessage } from "./errors";
import { cappedMessage, type DiagramCheck } from "./diagrams";

export const MERMAID_MAX_TEXT_SIZE = 10_000;

export const MERMAID_CONFIG = {
  startOnLoad: false,
  securityLevel: "strict",
  // Diagram text is untrusted and may carry %%{init}%% directives: `secure` lists every key one may not set,
  // spelled in full; suppressErrorRendering keeps mermaid from drawing its error bomb and leaking its scratch node.
  secure: [
    "secure",
    "securityLevel",
    "startOnLoad",
    "maxTextSize",
    "suppressErrorRendering",
    "maxEdges",
  ],
  maxTextSize: MERMAID_MAX_TEXT_SIZE,
  suppressErrorRendering: true,
} satisfies MermaidConfig;

export function refuseMermaid(source: string): string | null {
  if (source.trim() === "") {
    return "the fence is empty";
  }
  if (source.length > MERMAID_MAX_TEXT_SIZE) {
    return `the source is ${source.length} characters; a diagram may be at most ${MERMAID_MAX_TEXT_SIZE}`;
  }
  return null;
}

const FRONT_MATTER = /^([^\S\n\r]*)-{3}\s*[\n\r](.*?)[\n\r]\1-{3}\s*[\n\r]+/su;
const DIRECTIVE =
  /%{2}\{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!\}%{2}).|\r?\n)*))?\s*(?:\}%{2})?/giu;
const COMMENT_LINE = /^\s*%%(?!\{)[^\n]+\n?/gmu;
const HTML_TAG = /<(\w+)([^>]*)>/gu;

function mermaidLines(source: string): number[] {
  const normalized = source
    .replaceAll(/\r\n?/gu, "\n")
    .replaceAll(
      HTML_TAG,
      (_match, tag: string, attributes: string) =>
        `<${tag}${attributes.replaceAll(/="([^"]*)"/gu, "='$1'")}>`,
    );
  const front = FRONT_MATTER.exec(normalized);
  const body = front === null ? normalized : normalized.slice(front[0].length);
  const cleaned = body.replaceAll(DIRECTIVE, "").replaceAll(COMMENT_LINE, "").trimStart();
  const original = normalized.split("\n");
  const lines: number[] = [];
  let next = front === null ? 0 : (front[0].match(/\n/gu) ?? []).length;
  for (const line of cleaned.split("\n")) {
    const found = original.indexOf(line, next);
    const index = found === -1 ? next : found;
    lines.push(index + 1);
    next = index + 1;
  }
  return lines;
}

const JisonFailure = z.object({
  hash: z.object({
    loc: z.object({
      first_line: z.number().int().positive(),
      first_column: z.number().int().nonnegative(),
    }),
  }),
});

const LangiumFailure = z.object({
  result: z.object({
    lexerErrors: z.array(
      z.object({ line: z.number().optional(), column: z.number().optional(), message: z.string() }),
    ),
    parserErrors: z.array(
      z.object({
        token: z.object({ startLine: z.number().optional(), startColumn: z.number().optional() }),
        message: z.string(),
      }),
    ),
  }),
});

type LangiumError = { line: number | undefined; column: number | undefined; text: string };

function firstLangiumError(failure: z.infer<typeof LangiumFailure>): LangiumError | null {
  const lexer = failure.result.lexerErrors[0];
  if (lexer !== undefined) {
    return { line: lexer.line, column: lexer.column, text: lexer.message };
  }
  const parser = failure.result.parserErrors[0];
  return parser === undefined
    ? null
    : { line: parser.token.startLine, column: parser.token.startColumn, text: parser.message };
}

function place(value: number | undefined): number | null {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : null;
}

export function mermaidFailure(
  source: string,
  error: unknown,
): Extract<DiagramCheck, { ok: false }> {
  const lines = mermaidLines(source);
  const sourceLine = (line: number | null): number | null =>
    line === null ? null : (lines[line - 1] ?? line);
  const message = errorMessage(error);
  const jison = JisonFailure.safeParse(error);
  if (jison.success) {
    const sentences = message
      .split("\n")
      .map((part) => part.trim())
      .filter((part) => part !== "");
    const expecting = sentences.find((part) => part.startsWith("Expecting "));
    return {
      ok: false,
      line: sourceLine(jison.data.hash.loc.first_line),
      column: jison.data.hash.loc.first_column + 1,
      message: cappedMessage(
        expecting ?? sentences[0]?.replace(/:$/u, "") ?? "the diagram does not parse",
      ),
    };
  }
  const langium = LangiumFailure.safeParse(error);
  if (langium.success) {
    const first = firstLangiumError(langium.data);
    if (first !== null) {
      const line = place(first.line);
      const column = line === null ? null : place(first.column);
      return {
        ok: false,
        line: sourceLine(line),
        ...(column === null ? {} : { column }),
        message: cappedMessage(first.text.trim()),
      };
    }
  }
  if (error instanceof Error && error.name === "UnknownDiagramError") {
    return {
      ok: false,
      line: sourceLine(1),
      message:
        "its first line names no diagram kind mermaid knows — start with flowchart LR, sequenceDiagram, classDiagram, stateDiagram-v2, erDiagram, gantt, …",
    };
  }
  const first = message
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part !== "");
  return {
    ok: false,
    line: null,
    message: cappedMessage(first ?? "the diagram does not parse"),
  };
}
