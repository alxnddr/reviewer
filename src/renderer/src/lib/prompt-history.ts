import type { PullRequestHistoryResponse } from "../../../shared/pull-request-ipc";

// What a prompt's `{history}` becomes, from main's answer to writing the pull request's history
// file (`pr:history`, `main/pull-request/history.ts`), and what the surface that copied the prompt
// says about it. Every surface that builds a prompt for a pull request asks for the file at that
// moment (`stores/pull-request.ts`'s `promptHistoryFor`) and reads the answer through here, so the
// three cannot disagree about what a missing file looks like.
//
// **A file that could not be written never blocks the review.** The prompt is still built and
// copied: the history helps the agent, and a review without it is still a review. What `{history}`
// becomes then is a phrase that says so (`NO_HISTORY`), never a path, because a template's
// sentence ("read …") pointing at a file that is not there sends the agent looking for it, and a
// path that is there but stale would be worse. The surface shows one quiet sentence
// (`HISTORY_NOT_WRITTEN`) so the reader knows the agent was told less than usual.
//
// **A file without GitHub's conversation is still the file.** When GitHub could not be asked,
// main writes the local half and says inside the file that the conversation is missing; the path
// is handed over as usual and nothing on screen mentions it, since the agent reads that sentence
// where it matters.

/** `{history}` when no file was written: a phrase a template's sentence can carry in place of a
 * path, so the prompt says plainly there is nothing to read. Both default templates put it in
 * `read "{history}" for the earlier reviews…`, so it opens with "no file to read" and is a note in
 * words: the earlier "no history file (Reviewer could not write it)" read there as the name of a
 * file to open, parentheses and all. No slash, no dot, nothing that looks like a name on disk. */
export const NO_HISTORY =
  "no file to read: Reviewer could not write the pull request's history this time";

/** The one quiet sentence a surface shows when the file could not be written. */
export const HISTORY_NOT_WRITTEN =
  "Reviewer could not write the pull request's history, so the prompt names none.";

/** What a prompt gets from the history: `{history}`'s value, and the sentence to show beside the
 * copied prompt, or null when there is nothing to say. */
export type PromptHistory = {
  readonly value: string;
  readonly notice: string | null;
};

/** The answer to `pr:history`, read for a prompt. */
export function promptHistory(answer: PullRequestHistoryResponse): PromptHistory {
  if (answer.ok) {
    switch (answer.conversation) {
      case "read":
      case "unavailable":
        return { value: answer.path, notice: null };
    }
  }
  switch (answer.failure.code) {
    case "writeFailed":
    case "unexpected":
      return { value: NO_HISTORY, notice: HISTORY_NOT_WRITTEN };
  }
}

/** `{history}` in a branch's prompt when main could not write the branch's history. */
export const NO_BRANCH_HISTORY =
  "no file to read: Reviewer could not write the branch's history this time";

/** The sentence a branch's row shows when its history could not be written. */
export const BRANCH_HISTORY_NOT_WRITTEN =
  "Reviewer could not write the branch's history, so the prompt names none.";

/** A branch's history as `local:prepare` answered it: its path, or null when not written. */
export function branchPromptHistory(path: string | null): PromptHistory {
  return path === null
    ? { value: NO_BRANCH_HISTORY, notice: BRANCH_HISTORY_NOT_WRITTEN }
    : { value: path, notice: null };
}
