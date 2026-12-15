import { FilePath } from "./git";

export type HeadFile =
  | { kind: "text"; lines: number }
  | { kind: "binary" }
  | { kind: "tooLarge"; bytes: number; limit: number }
  | { kind: "absent" }
  | { kind: "unread" };

export type HeadLookup = { rev: string; read: (path: string) => HeadFile };

export function fileLines(text: string): string[] {
  if (text === "") {
    return [];
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  return lines;
}

export function headFileOf(text: string): Extract<HeadFile, { kind: "text" | "binary" }> {
  // A NUL byte is git's own test for binary.
  return text.includes("\u0000")
    ? { kind: "binary" }
    : { kind: "text", lines: fileLines(text).length };
}

export function isHeadPath(path: string): boolean {
  return FilePath.safeParse(path).success;
}
