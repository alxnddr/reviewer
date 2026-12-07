import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { ChosenGhPath, type GhChoiceRefusal } from "../../../shared/github-posting";

// The gh the reader picked in Settings ▸ GitHub, when the one their login shell finds is not it
// (a conda environment, a shim that needs a working directory). Main runs this file, so it is
// main's to choose, and only from main's own open dialog (`github/handlers.ts`): the window asks
// for the dialog and never names a path. When it was a setting, a renderer that could call
// `settings:set` could name any file — one a pull request's author committed with its execute
// bit into a worktree whose path the window knows — and main ran it with `--version`.
//
// **What a choice must be**, checked when it is made and again before every detection, so a
// value an earlier build stored, or a file swapped since, is held to the same rule and dropped
// when it fails: an absolute path; resolved with `realpath`, symlinks followed, so the checks
// below are about the file that would run; a regular file with an execute bit this process may
// use; and not inside the app's data directory, where Review Pull Request…'s worktrees of other
// people's code live (`main/pull-request/worktrees.ts`). Spawned is the resolved path, checked a
// moment before; stored is the path as picked, so a Homebrew-style link that an upgrade moves
// keeps working.

export type ChosenGhCheck = { ok: true; path: string } | { ok: false; refused: GhChoiceRefusal };

/** Whether `path` is `root` or under it. Compared case-folded: the Mac's disk usually is. */
function within(path: string, root: string): boolean {
  const rel = relative(root.toLowerCase(), path.toLowerCase());
  return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}

/** The file to run for `chosen`, or why it may not be run. `appData` is the app's userData. */
export async function checkChosenGh(chosen: string, appData: string): Promise<ChosenGhCheck> {
  if (!ChosenGhPath.safeParse(chosen).success) {
    return { ok: false, refused: "notFound" };
  }
  let path: string;
  try {
    path = await realpath(chosen);
  } catch {
    return { ok: false, refused: "notFound" };
  }
  try {
    const info = await stat(path);
    // `access` answers for this process; the mode for whether the file is meant to run at all.
    if (!info.isFile() || (info.mode & 0o111) === 0) {
      return { ok: false, refused: "notExecutable" };
    }
    await access(path, constants.X_OK);
  } catch {
    return { ok: false, refused: "notExecutable" };
  }
  let root = appData;
  try {
    root = await realpath(appData);
  } catch {
    // Not there yet: then nothing is inside it, and the plain path is compared.
  }
  return within(path, root) || within(path, appData)
    ? { ok: false, refused: "insideApp" }
    : { ok: true, path };
}

/** Where the choice is kept: main's settings file (`main/settings.ts`). */
export type ChosenGhStore = { read: () => string | null; write: (path: string | null) => void };

/** The chosen gh to run now — checked again, and forgotten when it no longer passes — or null
 * for "find it". */
export async function chosenGhNow(store: ChosenGhStore, appData: string): Promise<string | null> {
  const stored = store.read();
  if (stored === null) {
    return null;
  }
  const check = await checkChosenGh(stored, appData);
  if (!check.ok) {
    console.error(`The gh chosen in Settings is no longer usable (${check.refused}); finding one.`);
    store.write(null);
    return null;
  }
  return check.path;
}
