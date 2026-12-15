import { headFileOf, type HeadFile, type HeadLookup } from "../src/shared/head-file";
import { MAX_PATCH_BYTES } from "../src/shared/node/git-diff";
import { git, LITERAL_PATHSPECS } from "./git";

export type HeadFiles = {
  deps: { head: HeadLookup };
  failures: () => readonly string[];
};

export function headFiles(
  env: NodeJS.ProcessEnv,
  repo: string,
  rev: string,
  limit: number = MAX_PATCH_BYTES,
): HeadFiles {
  const failures: string[] = [];
  const known = new Map<string, HeadFile>();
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
    // Size from ls-tree first, so a file past the cap is a tooLarge verdict and not a cat-file overflow.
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

export function headFailureMessage(failures: readonly string[]): string {
  return failures.join("; ");
}
