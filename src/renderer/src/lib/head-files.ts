import type {
  CommitSha,
  FileContentsRequest,
  FileContentsResponse,
  RepoPath,
  ReviewRef,
} from "../../../shared/git";
import { isHeadPath } from "../../../shared/head-file";

// Files read at the review's head, for the code the document names *outside* the diff — a
// `<Code>` excerpt, and a reference to a file the diff does not carry, which opens in a reader
// of its own (`components/document/OutsideReference.tsx`). `shared/head-file.ts` says why that
// code is read at the head and how its lines are counted; this is the renderer's half: which
// head a session reads (`headSource`), and the window's memory of what it has read
// (`createHeadTexts`).
//
// The read is the `git:file-contents` channel the diff's context expander already uses, with a
// `ref` source — the same `git show <ref>:<path>` main validates and runs — so there is no new
// way into git, and a frozen review, which has no repository behind it, reads nothing: its
// figures say so quietly instead (`headSource` is null).
//
// The memory is an external store rather than component state, the way `ReladrawDiagram` holds
// its library load: a figure is drawn once per occurrence and holds nothing itself
// (`components/document/figures.test.ts`), and a file read once must still be there when the
// reader leaves the overview and comes back — the scroll return lands on a position in pixels,
// which is only right if every figure mounts at its final height. A figure's height is reserved
// from its line count before the read lands, so even the first mount does not move the page.

/** Where a session reads files at its head: the repository it reads (a relocated checkout's
 * own path, not the one the artifact named) and the commit. */
export type HeadSource = { repoPath: RepoPath; ref: ReviewRef };

/** The head a session's prose reads files at, or null when it can read none. `reviewedHead` —
 * the commit the review was written against, and the one `rvw` checked these lines at — when the
 * artifact recorded it, else the review's `head` ref. Null for a frozen review (its diff is the
 * embedded patch; there is no repository to read from, which is the expander's rule too,
 * `lib/diff/expand-context.ts`) and for a session that is not a review. */
export function headSource(input: {
  frozen: boolean;
  repoPath: RepoPath | null;
  reviewedHead: CommitSha | null;
  head: ReviewRef | null;
}): HeadSource | null {
  if (input.frozen || input.repoPath === null) {
    return null;
  }
  const ref = input.reviewedHead ?? input.head;
  return ref === null ? null : { repoPath: input.repoPath, ref };
}

/** One file's read, as a figure draws it. `failed` is git's failure (or no bridge at all), drawn
 * as "unavailable" and asked again by the next figure that mounts; `absent` is a settled answer —
 * there is no file at that path at the head. */
export type HeadText =
  | { kind: "loading" }
  | { kind: "present"; text: string }
  | { kind: "absent" }
  | { kind: "failed" };

/** The bridge's read, injected so the store is tested with a fake. */
export type HeadFetch = (request: FileContentsRequest) => Promise<FileContentsResponse>;

export type HeadTexts = {
  /** The read of `path` at `source` — the same object until it changes, which is what
   * `useSyncExternalStore` asks of a snapshot. `loading` until one is asked for and has landed. */
  get: (source: HeadSource, path: string) => HeadText;
  /** Ask for `path` at `source`, unless it is already read or being read. A failed read is asked
   * again: a failure is a moment (git busy, a lock), not a verdict about the file. The answer is
   * the caller's hold on that read: until it is called, the read is never let go to make room,
   * so a figure still on screen cannot be left waiting on a read nobody will ask for again. */
  request: (source: HeadSource, path: string, fetch: HeadFetch | null) => () => void;
  subscribe: (listener: () => void) => () => void;
};

/** How many files the window remembers. Prose names a handful; the bound is for a session left
 * open across many reviews, and the oldest settled read no mounted figure holds is the one let
 * go. A held read is never let go — evicting it would strand its figure at `loading`, since a
 * figure asks only when it mounts — so the bound can be exceeded by what is on screen, which is
 * itself bounded by what one surface draws. */
export const HEAD_TEXTS_LIMIT = 64;

const LOADING: HeadText = { kind: "loading" };
const FAILED: HeadText = { kind: "failed" };
const ABSENT: HeadText = { kind: "absent" };

export function createHeadTexts(limit: number = HEAD_TEXTS_LIMIT): HeadTexts {
  const texts = new Map<string, HeadText>();
  const listeners = new Set<() => void>();
  // How many mounted figures hold each read (`request`'s answer releases one).
  const holds = new Map<string, number>();
  // A path can contain neither a newline nor a NUL that survives `FilePath`, and neither can a
  // ref or a repository path, so a newline separates the three halves unambiguously.
  const keyOf = (source: HeadSource, path: string): string =>
    `${source.repoPath}\n${source.ref}\n${path}`;

  const settle = (key: string, text: HeadText): void => {
    texts.delete(key);
    texts.set(key, text);
    for (const [oldest, held] of texts) {
      if (texts.size <= limit) {
        break;
      }
      if (held.kind !== "loading" && !holds.has(oldest)) {
        texts.delete(oldest);
      }
    }
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    get: (source, path) => texts.get(keyOf(source, path)) ?? LOADING,
    request: (source, path, fetch) => {
      const key = keyOf(source, path);
      holds.set(key, (holds.get(key) ?? 0) + 1);
      let released = false;
      const release = (): void => {
        if (released) {
          return;
        }
        released = true;
        const count = (holds.get(key) ?? 1) - 1;
        if (count <= 0) {
          holds.delete(key);
        } else {
          holds.set(key, count);
        }
      };
      const known = texts.get(key);
      if (known !== undefined && known.kind !== "failed") {
        return release;
      }
      // The channel would refuse the request anyway (`FilePath`); a path no repository can hold
      // is simply not a file there, which is what the gate calls it too.
      if (!isHeadPath(path)) {
        settle(key, ABSENT);
        return release;
      }
      if (fetch === null) {
        if (known === undefined) {
          settle(key, FAILED);
        }
        return release;
      }
      settle(key, LOADING);
      fetch({ repoPath: source.repoPath, source: { kind: "ref", ref: source.ref }, path }).then(
        (response) => {
          if (!response.ok) {
            settle(key, FAILED);
          } else if (response.value.kind === "absent") {
            settle(key, ABSENT);
          } else {
            settle(key, { kind: "present", text: response.value.text });
          }
        },
        () => settle(key, FAILED),
      );
      return release;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
