import type { FileDiffMetadata } from "@pierre/diffs";
import type { ReviewAnchor } from "../review";
import { walkFileLines } from "./walk";

export type SnippetLineKind = "addition" | "deletion" | "context";

export type SnippetLine = {
  kind: SnippetLineKind;
  line: number;
  text: string;
};

export type DiffSnippet = {
  lines: SnippetLine[];
  hidden: number;
};

// Pierre's line arrays keep each line's own terminator.
function lineText(raw: string | undefined): string {
  return (raw ?? "").replace(/\r?\n$/u, "");
}

function walkSide(
  file: FileDiffMetadata,
  side: ReviewAnchor["side"],
  visit: (line: SnippetLine) => boolean,
): void {
  const texts = side === "additions" ? file.additionLines : file.deletionLines;
  walkFileLines(file, (line) => {
    if (line.side !== side) {
      return true;
    }
    return visit({ kind: line.kind, line: line.lineNumber, text: lineText(texts[line.index]) });
  });
}

export function snippetForAnchor(
  file: FileDiffMetadata,
  anchor: ReviewAnchor,
  maxLines: number,
): DiffSnippet | null {
  const lines: SnippetLine[] = [];
  let matched = 0;
  walkSide(file, anchor.side, (line) => {
    if (line.line > anchor.endLine) {
      return false;
    }
    if (line.line >= anchor.startLine) {
      matched += 1;
      if (lines.length < maxLines) {
        lines.push(line);
      }
    }
    return true;
  });
  return lines.length === 0 ? null : { lines, hidden: matched - lines.length };
}
