// What a path on disk holds, told by its name alone: a review is a folder (`x.reviewer`), that
// folder zipped (`x.reviewer.zip`), or a legacy artifact (`x.reviewer.json`). A closed set, so a
// reader that dispatches on it handles every kind or does not compile, and the one place the three
// suffixes are spelled, so the CLI, main and the renderer cannot each grow a copy that drifts.
//
// Node-free on purpose: the renderer names files too (the recents row's title, the drop zone's
// copy), and `shared/node/` is out of its reach. The name decides before anything is read, so a
// mistyped pick costs no `stat`; whether the disk agrees (a folder is a directory, a zip a file)
// is the reading shell's question (`shared/node/review-store/`).

export type ReviewKind = "folder" | "zip" | "json";

/** The suffix each kind's name ends with. `zip` and `json` both end in `.reviewer.` and a word,
 * and none of the three is a suffix of another, so the order they are tried in does not matter.
 * A switch with no default rather than a record, so a fourth kind is a compile error here; and
 * `src/main/github/never-submit.test.ts` refuses a property named `json` anywhere in `shared/`,
 * because that is a request body's shape. */
export function reviewSuffix(kind: ReviewKind): string {
  switch (kind) {
    case "folder":
      return ".reviewer";
    case "zip":
      return ".reviewer.zip";
    case "json":
      return ".reviewer.json";
  }
}

const KINDS: readonly ReviewKind[] = ["zip", "json", "folder"];

/** The kind `path`'s last segment says it is, or null when it names none. Slashes a shell's tab
 * completion leaves on a folder (`x.reviewer/`) are not part of the name, and a name that is only
 * the suffix (`.reviewer`) names nothing. Case-sensitive, as every reader of `.reviewer.json` has
 * been: `x.Reviewer` is not a review. */
export function reviewKindOf(path: string): ReviewKind | null {
  const trimmed = path.replace(/\/+$/u, "");
  const name = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  return (
    KINDS.find((kind) => {
      const suffix = reviewSuffix(kind);
      return name.length > suffix.length && name.endsWith(suffix);
    }) ?? null
  );
}
