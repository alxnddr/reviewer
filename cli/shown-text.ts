import { asShowableBlock, withinOneLine } from "../src/shared/unshowable";

const MAX_FIELD = 400;

export function shownField(text: string, max: number = MAX_FIELD): string {
  const clean = withinOneLine(text);
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

const MAX_BLOCK_LINE = 1000;

export function shownBlock(text: string): string {
  return asShowableBlock(text)
    .split("\n")
    .map((line) => (line.length > MAX_BLOCK_LINE ? `${line.slice(0, MAX_BLOCK_LINE)}…` : line))
    .join("\n");
}

export function widest(cells: readonly string[]): number {
  return Math.max(0, ...cells.map((cell) => cell.length));
}
