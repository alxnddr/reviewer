import { FilePath } from "./git";

// A file read at the review's head — the one way prose may name code the diff does not carry.
//
// A reference (`[label](path:lines)`) and a location attribute used to be held to the diff alone:
// a path outside it was refused, and an author who needed the reader to see the unchanged
// function a change calls had to demote it to a backticked path nobody could open. But a file
// that is not in the diff is, by definition, unchanged — its text is the same at the base and at
// the head — so it has exactly one text to show, and the review's head names it. The gate reads
// that text through git, the app reads the same text through `git:file-contents`, and both count
// its lines with `fileLines` below, so "lines 40-52 exist" means the same thing to the two.
//
// Which head: the commit the review was written against (`reviewedHead`) when the artifact
// records it, else its `head` ref — the reading an anchor's lines were authored against, rather
// than wherever the branch has moved since.
//
// The gate is pure (`tools/review-validator.ts`) and never reads git: the CLI shell builds a
// `HeadLookup` (`cli/head-files.ts`) and hands it in, the way it hands in the diagram drawers.
// Node-free, because the renderer reads files the same way.

/** What reading one path at the head found. `text` carries the line count, the only fact the
 * gate needs; `binary` is a blob with a NUL in it, which has no lines a figure could show;
 * `absent` is no file at that path (never there, deleted, a directory, or a path no repo could
 * hold). `tooLarge` is a file bigger than a git read is allowed to return (`limit`, the same
 * output cap the app's runner holds its `git:file-contents` read to), so neither side can read
 * its lines: a verdict about the reference, not a failure of the shell. `unread` is a read the
 * shell could not make — git failed — which is not a verdict about the review at all: the gate
 * checks nothing against it, and the shell that saw the failure reports it as one it could not
 * run past (exit 2). */
export type HeadFile =
  | { kind: "text"; lines: number }
  | { kind: "binary" }
  | { kind: "tooLarge"; bytes: number; limit: number }
  | { kind: "absent" }
  | { kind: "unread" };

/** How the gate reads files at the head: the commit it reads at, as the report names it, and a
 * synchronous read per path (the shell remembers each answer). */
export type HeadLookup = { rev: string; read: (path: string) => HeadFile };

/** A file's lines, the way both sides count them: split on `\n`, and the newline that ends the
 * last line does not start another. So `"a\nb\n"` and `"a\nb"` are both two lines, as git's own
 * diff numbers them, and an empty file has none. A `\r` stays with its line: it is part of the
 * text a figure draws, and it changes no count. */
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

/** A blob's text as the reading it is. A NUL byte is git's own test for binary content, and the
 * one that matters here: text with one in it is not lines anybody can read in a figure. */
export function headFileOf(text: string): Extract<HeadFile, { kind: "text" | "binary" }> {
  return text.includes("\u0000")
    ? { kind: "binary" }
    : { kind: "text", lines: fileLines(text).length };
}

/** Whether a reference's path is one a head read may be asked for at all — the same
 * `FilePath` rule the `git:file-contents` channel validates its request with, so a path the gate
 * passes is a path the app can ask for. `..`, an absolute path and a control byte are not
 * files in a repository; the gate answers them `absent` without asking git. */
export function isHeadPath(path: string): boolean {
  return FilePath.safeParse(path).success;
}
