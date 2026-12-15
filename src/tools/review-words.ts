import type { Root } from "mdast";
import { visit } from "unist-util-visit";
import { parseMarkdown } from "../shared/markdown";
import { parseDocument } from "../shared/document";

export function overviewProseWords(body: string): number {
  const parsed = parseDocument(body);
  const tree: Root = parsed.ok ? parsed.tree : parseMarkdown(body);
  let words = 0;
  visit(tree, "paragraph", (paragraph) => {
    visit(paragraph, "text", (text) => {
      words += text.value.match(/\S+/gu)?.length ?? 0;
    });
    return "skip";
  });
  return words;
}

export function overviewWordsOf(value: unknown): number | null {
  if (!isRecord(value)) {
    return null;
  }
  const { overview } = value;
  if (overview === undefined) {
    return 0;
  }
  if (!isRecord(overview)) {
    return null;
  }
  const { body } = overview;
  return typeof body === "string" ? overviewProseWords(body) : null;
}

export const OVERVIEW_WORD_BUDGET = 400;

export const OVERVIEW_WORD_AIM = { least: 100, most: 250 } as const;

export function overviewWordsLine(words: number): string {
  const { least, most } = OVERVIEW_WORD_AIM;
  return `overview prose: ${words} ${words === 1 ? "word" : "words"} (aim ${least}–${most}; warns past ${OVERVIEW_WORD_BUDGET})`;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
