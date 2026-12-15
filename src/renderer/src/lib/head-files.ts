import type {
  CommitSha,
  FileContentsRequest,
  FileContentsResponse,
  RepoPath,
  ReviewRef,
} from "../../../shared/git";
import { isHeadPath } from "../../../shared/head-file";

export type HeadSource = { repoPath: RepoPath; ref: ReviewRef };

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

export type HeadText =
  | { kind: "loading" }
  | { kind: "present"; text: string }
  | { kind: "absent" }
  | { kind: "failed" };

export type HeadFetch = (request: FileContentsRequest) => Promise<FileContentsResponse>;

export type HeadTexts = {
  get: (source: HeadSource, path: string) => HeadText;
  request: (source: HeadSource, path: string, fetch: HeadFetch | null) => () => void;
  subscribe: (listener: () => void) => () => void;
};

export const HEAD_TEXTS_LIMIT = 64;

const LOADING: HeadText = { kind: "loading" };
const FAILED: HeadText = { kind: "failed" };
const ABSENT: HeadText = { kind: "absent" };

export function createHeadTexts(limit: number = HEAD_TEXTS_LIMIT): HeadTexts {
  const texts = new Map<string, HeadText>();
  const listeners = new Set<() => void>();
  const holds = new Map<string, number>();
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
