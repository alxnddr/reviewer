// Which file `/usr/bin/env` starts for a program word, decided the way it decides it, so the file
// Settings names is the file Review starts. Pure: every question about the disk is the caller's
// `answer`, so the walk is tested over a table of answers and held against the real `env` in
// `runner.test.ts`.
//
// **`env` looks the name up with `execvp`** (macOS's `env` is FreeBSD's: `execvp(*argv, argv)`,
// then exit 127 when the error is `ENOENT` and 126 otherwise), and macOS's `execvp` is Libc's
// `execvP` (`gen/exec.c`), whose rule, as read there and measured here with `env` itself
// (2026-12-10, `evidence/fix-verify4/measure/execvp*.txt`):
//
//   - A name holding `/` is not looked up: `execve` is tried on it as it is.
//   - Otherwise each PATH entry in order, split at `:`, an empty entry meaning `.`, the candidate
//     being the entry, `/` and the name. An entry and name too long for a path (`MAXPATHLEN`) are
//     skipped with a complaint.
//   - `execve` on the candidate: success ends the walk. `ENOENT`, `ENOTDIR`, `ELOOP` and
//     `ENAMETOOLONG` (no such file, a dangling link, a script whose `#!` names an interpreter that
//     is not there) go on to the next entry. `ENOEXEC` (an executable with no `#!`, an empty one)
//     runs it with `/bin/sh`, which is a start. `EACCES` (a folder, a file that is not executable,
//     an interpreter that cannot be run) goes on to the next entry and is remembered.
//   - With no entry left, the error is `EACCES` if one was remembered (126), else `ENOENT` (127).
//
// So a folder of the name, or a file that is not executable, earlier on the PATH is passed over and
// a later file is started; a link is followed; a folder of the PATH holding a space is a folder
// like any other. The check this replaced asked the shell's `command -v`, which differs from that
// in dash (it named the non-executable earlier file) and ksh (it quoted a path with a space).
//
// What `answer` cannot see is the caller's to say: `runner.ts`'s `execAnswer` asks `stat`,
// `access` and the file's first line, which is what `execve` reads.

/** Why `execve` would not start a file that is there. `interpreterMissing` is `ENOENT` (the walk
 * goes on as for no file); the rest are `EACCES`. */
export type CannotStart = "folder" | "notExecutable" | "interpreterMissing" | "interpreterUnusable";

/** What `execve` would answer for one candidate path. */
export type ExecAnswer =
  | { kind: "starts" }
  | { kind: "absent" }
  | { kind: "cannotStart"; why: CannotStart };

/** The first file of the name the walk passed over, for the sentence that says why none started. */
export type PassedOver = { path: string; why: CannotStart };

export type Lookup =
  | { kind: "found"; path: string }
  | { kind: "notFound"; passedOver: PassedOver | null };

/** Whether `execvp` looks `name` up along the PATH: only when it holds no `/`. The program word is
 * asked as `programOf` gives it, so `~` alone, the home's path, is a path and is never looked up. */
export function searchesPath(name: string): boolean {
  return !name.includes("/");
}

/** Libc's `MAXPATHLEN`: an entry and a name longer than this together are skipped. */
const MAXPATHLEN = 1024;

/** The file `env` starts for `name` under `path`, or that it starts none. */
export async function lookUp(
  name: string,
  path: string,
  answer: (candidate: string) => Promise<ExecAnswer>,
): Promise<Lookup> {
  if (!searchesPath(name)) {
    return asIs(name, await answer(name));
  }
  if (name === "") {
    return { kind: "notFound", passedOver: null };
  }
  let passedOver: PassedOver | null = null;
  for (const entry of path.split(":")) {
    const folder = entry === "" ? "." : entry;
    if (byteLength(folder) + byteLength(name) + 2 > MAXPATHLEN) {
      continue;
    }
    const candidate = `${folder}/${name}`;
    const found = await answer(candidate);
    if (found.kind === "starts") {
      return { kind: "found", path: candidate };
    }
    if (found.kind === "cannotStart") {
      passedOver ??= { path: candidate, why: found.why };
    }
  }
  return { kind: "notFound", passedOver };
}

/** A path tried as it is, with no walk. */
function asIs(path: string, answer: ExecAnswer): Lookup {
  switch (answer.kind) {
    case "starts":
      return { kind: "found", path };
    case "absent":
      return { kind: "notFound", passedOver: null };
    case "cannotStart":
      return { kind: "notFound", passedOver: { path, why: answer.why } };
  }
}

/** A path's length as `execvP` measures it: bytes. */
function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}
