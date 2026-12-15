import type { PatchFile } from "../../../../shared/diff/patch";
import { walkFileLines } from "../../../../shared/diff/walk";

export type DiffSide = "additions" | "deletions";

export type DiffLineRef = {
  fileId: string;
  side: DiffSide;
  lineNumber: number;
};

export type SearchIndexLine = DiffLineRef & { text: string; lowerText: string };

export type SearchQuery = { text: string; caseSensitive: boolean };

function stripEol(line: string): string {
  return line.replace(/\r?\n$/u, "");
}

function appendFileLines(
  index: SearchIndexLine[],
  fileId: string,
  fileDiff: PatchFile["fileDiff"],
): void {
  const { additionLines, deletionLines } = fileDiff;
  walkFileLines(fileDiff, (line) => {
    if (line.kind === "context" && line.side === "deletions") {
      return;
    }
    const lines = line.side === "additions" ? additionLines : deletionLines;
    const text = stripEol(lines[line.index] ?? "");
    index.push({
      fileId,
      side: line.side,
      lineNumber: line.lineNumber,
      text,
      lowerText: text.toLowerCase(),
    });
  });
}

export function buildSearchIndex(files: readonly PatchFile[]): SearchIndexLine[] {
  const index: SearchIndexLine[] = [];
  for (const file of files) {
    appendFileLines(index, file.path, file.fileDiff);
  }
  return index;
}

export function partialSignature(files: readonly PatchFile[]): string {
  return files.map((file) => (file.fileDiff.isPartial ? "1" : "0")).join("");
}

export function findMatches(index: readonly SearchIndexLine[], query: SearchQuery): DiffLineRef[] {
  const needle = query.caseSensitive ? query.text : query.text.toLowerCase();
  if (needle.length === 0) {
    return [];
  }
  const matches: DiffLineRef[] = [];
  for (const line of index) {
    const haystack = query.caseSensitive ? line.text : line.lowerText;
    if (haystack.includes(needle)) {
      matches.push({ fileId: line.fileId, side: line.side, lineNumber: line.lineNumber });
    }
  }
  return matches;
}
