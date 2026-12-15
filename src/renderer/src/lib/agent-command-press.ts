import type { AgentCommandStatus, CommandRunRequest } from "../../../shared/agent-command-ipc";
import type { CommitSha } from "../../../shared/git";
import { TITLE_MAX } from "../../../shared/github-ipc";
import type { PullRequest } from "../../../shared/pull-request";
import type { PullRequestBase } from "../../../shared/pull-request-ipc";
// Relative, not `@/`, because a store's type is read here (`recent-reviews.ts` says why).
import type { PressCommand, RunAnswer } from "../stores/agent-command";
import { runTarget, type RunTarget } from "./agent-command-words";
import type { QueueAction } from "./review-queue";

// What one press of Review does, given the reader's command: the one decision the start screen
// queue's Review and Re-review, Review Pull Request…'s fetch and the overview callout's re-review
// all ask, so the three cannot drift.
//
// **With a command saved and not off, the press runs it instead of copying the prompt.** A reader
// who set a command pastes nothing, so a copy on every press would only overwrite what they had on
// the clipboard; the prompt stays one press away (Copy prompt on the line under the press). With
// no command, or one this run of the app will not run (`off`), the press copies, as it always did.
//
// **A refused run falls back to exactly the copy.** Main may still refuse at the press: the line
// was removed meanwhile, the worktree is gone, the prompt file could not be written, the pull
// request's last run has not ended. Each of those, and an IPC call that rejected, ends in the copy
// the press would have made without a command, under the surface's own clipboard rule (copied only
// while the screen or dialog that was pressed is still up), and the line under the press says
// which. So a command never strands the reader without the prompt.

/** What a press will do, decided before it, so the surface can say so on its button. */
export type PressPlan = { kind: "copy" } | ({ kind: "run" } & RunTarget);

/** The plan for a press under `status`: run the saved line when there is one and this run of the
 * app runs it, else copy. A status not answered yet is a copy: nothing is known to run.
 *
 * A line whose program the last check found no file to start for is still run, and the surfaces
 * say so before the press (`trouble`: `notFound`). That answer may be stale (the reader may have
 * installed the program since), and the run is the honest check: its line under the press says
 * what `env` said and offers the prompt. Copying instead would make a stale answer decide. The
 * one answer that stops a run is a PATH holding a folder that is not a full path, and main
 * decides that, not this plan: it refuses the run, and the press copies. */
export function pressPlan(status: AgentCommandStatus | null): PressPlan {
  if (status === null || status.command === null || status.off !== null) {
    return { kind: "copy" };
  }
  return { kind: "run", ...runTarget(status) };
}

/** Carries out `plan` for one press: runs the command when the plan says so, through `run` (the
 * command store's), and answers what came of it. The caller copies the prompt when
 * `copiesPrompt` says so. */
export async function pressCommand(
  plan: PressPlan,
  request: CommandRunRequest,
  run: (request: CommandRunRequest) => Promise<RunAnswer>,
): Promise<PressCommand> {
  if (plan.kind === "copy") {
    return { kind: "none" };
  }
  const answer = await run(request);
  return answer.ok ? { kind: "started" } : { kind: "refused", code: answer.code };
}

/** Whether a press copies the prompt: always, unless the command started. */
export function copiesPrompt(command: PressCommand): boolean {
  switch (command.kind) {
    case "none":
    case "refused":
      return true;
    case "started":
      return false;
  }
}

/** What a press knows about its pull request, besides the prompt it built. */
export type RunFacts = {
  pr: PullRequest;
  action: QueueAction;
  base: PullRequestBase;
  /** The commit the worktree stands on after the fetch. */
  head: CommitSha;
  /** GitHub's title, or empty when the surface has none. */
  title: string;
  /** GitHub's login for the author, or null. */
  author: string | null;
  prompt: string;
  /** What the reader asked the press to focus on, or empty. */
  focus: string;
};

/** The request for one press: values only, never a path or a program (main computes the worktree
 * and runs the line it keeps). A title is cut to what the schema takes, and an empty author is
 * none. */
export function runRequest(facts: RunFacts): CommandRunRequest {
  const base = {
    target: { kind: "pullRequest", pullRequest: facts.pr } as const,
    base: facts.base,
    head: facts.head,
    title: facts.title.slice(0, TITLE_MAX),
    author: facts.author === null || facts.author === "" ? null : facts.author,
    prompt: facts.prompt,
    focus: facts.focus,
  };
  switch (facts.action.kind) {
    case "review":
      return { ...base, kind: "review" };
    case "reReview":
      return { ...base, kind: "reReview", since: facts.action.since };
  }
}
