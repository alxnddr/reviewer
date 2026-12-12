import { headFileOf, type HeadFile, type HeadLookup } from "../src/shared/head-file";
import { MAX_PATCH_BYTES } from "../src/shared/node/git-diff";
import { git, LITERAL_PATHSPECS } from "./git";

// How `rvw` reads a file at the review's head for the gate (`shared/head-file.ts` says why prose
// may name code outside the diff, and why the head is where it is read). The validator is pure
// and never spawns git, so this is the read it is handed (`ValidationDeps.head`), the way
// `cli/diagrams.ts` hands it the diagram drawers.
//
// Lazy, and remembered. Nothing is spawned until the gate asks about a path — a review that
// names nothing outside its diff costs no git call at all, which is what keeps an embedded
// review checkable on a machine without its repository, exactly as before — and each path is read
// once however many references name it.
//
// Two reads per path, both structured: `git ls-tree -l` says whether the path is a file at
// that commit, which blob it is and how big, and `git cat-file blob` reads it. The size is asked
// first so a file past the output cap is answered `tooLarge` from the listing — a verdict the gate
// can give, since the app's read overflows the same cap — instead of a `cat-file` that overflows
// and reaches the command as a failure whose only advice, "narrow the range", is about diffs. Asking `git show rev:path`
// instead would leave "is not there" to be told from "git broke" by matching stderr prose, and
// a directory or a submodule apart from a file the same way. The path rides after `--` under
// `--literal-pathspecs`, so a `*` in a name is a character and not a glob, and the rev is the
// artifact's own `reviewedHead` (a full sha) or `head` (a validated `ReviewRef`), so neither can
// become a flag.
//
// A git failure is not the review's fault, so it is not reported as a problem: the read answers
// `unread`, which the gate checks nothing against, and the failure is kept for the command, which
// refuses to call the review ready or not on a check it could not make (exit 2, `failures`).

/** The gate's head read, and what went wrong making it. */
export type HeadFiles = {
  /** What the command hands the gate, beside the diagram drawers. */
  deps: { head: HeadLookup };
  /** Every git failure a read met, in the order met — empty when every read was answered. */
  failures: () => readonly string[];
};

/** The head read for one run of `check` or `emit`, at `rev` in `repo`. `limit` is the most a file
 * may hold to be read — the runner's output cap, which is the app's too; a test lowers it. */
export function headFiles(
  env: NodeJS.ProcessEnv,
  repo: string,
  rev: string,
  limit: number = MAX_PATCH_BYTES,
): HeadFiles {
  const failures: string[] = [];
  const known = new Map<string, HeadFile>();
  // Resolved on the first read: a review that asks about no path never reaches git.
  let commit: { ok: true; sha: string } | { ok: false } | null = null;

  const resolveCommit = (): string | null => {
    if (commit === null) {
      const resolved = git(env, repo, {
        subcommand: "rev-parse",
        args: ["--verify", "--quiet", `${rev}^{commit}`],
      });
      const sha = resolved.ok ? resolved.stdout.trim() : "";
      if (sha === "") {
        failures.push(
          `cannot read ${rev} in ${repo} to check the references outside the diff${resolved.ok ? "" : `: ${resolved.message}`}`,
        );
        commit = { ok: false };
      } else {
        commit = { ok: true, sha };
      }
    }
    return commit.ok ? commit.sha : null;
  };

  const readPath = (path: string): HeadFile => {
    const sha = resolveCommit();
    if (sha === null) {
      return { kind: "unread" };
    }
    const listed = git(env, repo, {
      config: LITERAL_PATHSPECS,
      subcommand: "ls-tree",
      args: ["-l", "-z", "--full-tree", sha, "--", path],
    });
    if (!listed.ok) {
      failures.push(listed.message);
      return { kind: "unread" };
    }
    const blob = blobOf(listed.stdout, path);
    if (blob === null) {
      return { kind: "absent" };
    }
    if (blob.bytes > limit) {
      return { kind: "tooLarge", bytes: blob.bytes, limit };
    }
    const read = git(env, repo, { subcommand: "cat-file", args: ["blob", blob.object] });
    if (!read.ok) {
      failures.push(read.message);
      return { kind: "unread" };
    }
    return headFileOf(read.stdout);
  };

  return {
    deps: {
      head: {
        rev,
        read: (path) => {
          const answer = known.get(path) ?? readPath(path);
          known.set(path, answer);
          return answer;
        },
      },
    },
    failures: () => failures,
  };
}

/** The blob `ls-tree -l -z` lists for exactly `path` — its id and its size in bytes — or null
 * when the path is not a file there: not listed at all, or listed as a `tree` (a directory) or a
 * `commit` (a submodule), neither of which has lines. Each record is
 * `<mode> <type> <object> <size>\t<path>`, NUL-terminated, with the size right-aligned in spaces
 * (and `-` for anything but a blob). */
export function blobOf(listing: string, path: string): { object: string; bytes: number } | null {
  for (const record of listing.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab === -1 || record.slice(tab + 1) !== path) {
      continue;
    }
    const [, type, object, size] = record.slice(0, tab).split(/ +/u);
    return type === "blob" &&
      object !== undefined &&
      /^[0-9a-f]+$/u.test(object) &&
      size !== undefined &&
      /^\d+$/u.test(size)
      ? { object, bytes: Number(size) }
      : null;
  }
  return null;
}

/** The one sentence a run that could not read the head exits 2 with. */
export function headFailureMessage(failures: readonly string[]): string {
  return failures.join("; ");
}
