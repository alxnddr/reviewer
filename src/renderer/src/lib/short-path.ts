// A path cut to fit one line, for Review Pull Request…'s checkout and worktree, where a full
// `/Users/you/Library/Application Support/Reviewer/worktrees/acme/widget-482` wrapped to two
// lines and pushed the result under the dialog's edge. The caller puts the whole path in a
// tooltip.
//
// **The middle goes, the ends stay.** The first folder says where on the machine the path is and
// the last ones say which checkout or worktree it is; the folders between are what nobody reads.
//
// **No `~` for the home directory.** The window does not know it: the sandboxed renderer has no
// `process` or `os`, and no answer main sends carries it. Guessing it from `/Users/<name>` would
// write `~` for another account's folder too, and a new IPC field for a shorter path is not worth
// one. So a path under home keeps its `/Users/you` start and loses its middle like any other.
//
// **A path that already starts with `…` gets no second one.** The command row's preview writes
// `…/Reviewer/worktrees/acme/widget-42` before any worktree tells it where main's folder is
// (`lib/agent-command-preview.ts`). Keeping that `…` as the first folder and adding the cut's own
// drew `…/…/worktrees/acme/widget-42`: two elisions where the reader needs one, and a folder of
// room spent on them. Such a path keeps its `…` as the whole head instead.

/** What stands for the folders cut from the middle. */
const ELIDED = "…";

/** `path` as it is when it is at most `max` characters, else its first folder, `…`, and as many
 * of its last folders as fit, else `…` and the end of its last folder. A path whose first folder
 * is `…` already keeps that one alone. */
export function shortPath(path: string, max: number): string {
  if (path.length <= max) {
    return path;
  }
  const parts = path.split("/");
  const absolute = parts[0] === "";
  const folders = absolute ? parts.slice(1) : parts;
  const first = folders[0] ?? "";
  const head = first === ELIDED ? ELIDED : `${absolute ? "/" : ""}${first}/${ELIDED}`;
  let tail = "";
  for (const folder of folders.slice(1).toReversed()) {
    const longer = tail === "" ? folder : `${folder}/${tail}`;
    if (`${head}/${longer}`.length > max) {
      break;
    }
    tail = longer;
  }
  if (tail !== "") {
    return `${head}/${tail}`;
  }
  return `${ELIDED}${path.slice(path.length - (max - ELIDED.length))}`;
}
