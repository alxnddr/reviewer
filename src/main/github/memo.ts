import type { GitHubResult } from "../../shared/github-ipc";
import { authScope, type GitHubAuth } from "./client";

const ANSWER_MEMO_MS = 60_000;

export type MemoOptions = { now?: () => number; memoMs?: number };

export type AnswerMemo<T> = (
  key: string,
  fresh: boolean,
  ask: () => Promise<GitHubResult<T>>,
) => Promise<GitHubResult<T>>;

type Kept<T> = { at: number; answer: Promise<GitHubResult<T>> };

export function memoKey(auth: GitHubAuth, name: string): string {
  return `${authScope(auth)}|${name.toLowerCase()}`;
}

export function createAnswerMemo<T>(options: MemoOptions = {}): AnswerMemo<T> {
  const now = options.now ?? Date.now;
  const memoMs = options.memoMs ?? ANSWER_MEMO_MS;
  const answers = new Map<string, Kept<T>>();
  return (key, fresh, ask) => {
    const kept = answers.get(key);
    if (!fresh && kept !== undefined && now() - kept.at < memoMs) {
      return kept.answer;
    }
    const answer = ask().then((result) => {
      if (!result.ok && answers.get(key)?.answer === answer) {
        answers.delete(key);
      }
      return result;
    });
    answers.set(key, { at: now(), answer });
    for (const [other, entry] of answers) {
      if (now() - entry.at >= memoMs) {
        answers.delete(other);
      }
    }
    return answer;
  };
}
