import type { Root } from "mdast";
import { visit } from "unist-util-visit";
import { parseMarkdown } from "../shared/markdown";
import { parseDocument } from "../shared/document";
import { countLabel } from "../shared/plural";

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

type OverviewHolder = { readonly overview?: { readonly body: string } | undefined };

export function overviewWordsOf({ overview }: OverviewHolder): number {
  return overview === undefined ? 0 : overviewProseWords(overview.body);
}

export const OVERVIEW_WORD_BUDGET = 400;

const OVERVIEW_WORD_AIM = { least: 100, most: 250 } as const;

export function overviewWordsLine(words: number): string {
  const { least, most } = OVERVIEW_WORD_AIM;
  return `overview prose: ${countLabel(words, "word")} (aim ${least}–${most}; warns past ${OVERVIEW_WORD_BUDGET})`;
}
