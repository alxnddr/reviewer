import { randomUUID } from "node:crypto";
import type {
  CommandRun,
  CommandRunRequest,
  CommandRunResponse,
} from "../../shared/agent-command-ipc";
import {
  autoReviewAllowed,
  autoReviewFailed,
  autoReviewStarted,
  autoReviewStep,
  startedToday,
  type AutoReviewCandidate,
  type AutoReviewConsent,
  type AutoReviewRecord,
  type AutoReviewSkip,
  type AutoRun,
} from "../../shared/auto-review";
import type { CommitSha } from "../../shared/git";
import { TITLE_MAX } from "../../shared/github-ipc";
import { promptHistory } from "../../shared/prompt-history";
import { pullRequestKey, type PullRequest } from "../../shared/pull-request";
import {
  PullRequestBase,
  type PullRequestHistoryResponse,
  type PullRequestLocateResponse,
  type PullRequestPrepareRequest,
  type PullRequestPrepareResponse,
} from "../../shared/pull-request-ipc";
import { promptFor } from "../../shared/pull-request-prompt";
import { autoReviewText } from "../../shared/queue-watch";
import type { AutoReviewStatus } from "../../shared/queue-watch-ipc";
import type { AutoReviewSettings } from "../../shared/settings";
import type { Teller } from "./tell";
import type { WatchDeps } from "./watch";

// Review automatically, carried out: after each successful check (`watch.ts`'s `consider`), the
// decision is `shared/auto-review.ts`'s, and a start is exactly a Review press made by main: find
// the checkout, fetch into the pull request's worktree (the same queued prepare the window's press
// takes), write the history, build the prompt from the reader's template, and run the line the
// reader confirmed through the command handlers' own `run`, which refuses an exposed run and an
// unsafe PATH as it does for a press. Main, not the window, because no window need be open.
// Electron-free, every effect handed in, so `auto-review.test.ts` runs it under plain node.
//
// The record (the day's count, the last start, the last skip) is main's key, read and written
// around each decision, so a relaunch keeps the count. A failed start is the last skip and is not
// counted. No timer of its own: it acts only when a check has an answer.

/** What came of one start. */
export type AutoPressOutcome =
  | { kind: "started"; head: CommitSha }
  | { kind: "failed"; skip: AutoReviewSkip };

export type AutoPressDeps = {
  locate: (pr: PullRequest) => Promise<PullRequestLocateResponse>;
  prepare: (request: PullRequestPrepareRequest) => Promise<PullRequestPrepareResponse>;
  history: (pr: PullRequest) => Promise<PullRequestHistoryResponse>;
  /** The reader's prompt template for a pull request. */
  template: () => string;
  /** The command handlers' `run`. */
  run: (request: CommandRunRequest) => Promise<CommandRunResponse>;
};

/** One Review press, made by main for `candidate`. */
export async function pressAutomatically(
  deps: AutoPressDeps,
  candidate: AutoReviewCandidate,
): Promise<AutoPressOutcome> {
  const { item, action } = candidate;
  const pullRequest = item.pullRequest;
  const failed = (
    kind: AutoReviewSkip["kind"] & ("noCheckout" | "fetchFailed" | "noBase" | "commandRefused"),
  ): AutoPressOutcome => ({
    kind: "failed",
    skip: { kind, pullRequest },
  });
  const base = PullRequestBase.safeParse(candidate.base);
  if (!base.success) {
    return failed("noBase");
  }
  const located = await deps.locate(pullRequest);
  if (!located.ok) {
    return failed("fetchFailed");
  }
  if (located.value.kind !== "found") {
    return failed("noCheckout");
  }
  const { checkout } = located.value;
  const prepared = await deps.prepare({
    pullRequest,
    checkout: { repoPath: checkout.repo.path, remote: checkout.remote },
    base: base.data,
    operation: randomUUID(),
  });
  if (!prepared.ok) {
    return failed("fetchFailed");
  }
  const history = promptHistory(await deps.history(pullRequest));
  const request = {
    target: { kind: "pullRequest", pullRequest } as const,
    base: base.data,
    head: prepared.value.head,
    title: item.title.slice(0, TITLE_MAX),
    author: item.author,
    prompt: promptFor(deps.template(), pullRequest, prepared.value, history.value),
    focus: "",
  };
  const answer = await deps.run(
    action.kind === "review"
      ? { ...request, kind: "review" }
      : { ...request, kind: "reReview", since: action.since },
  );
  return answer.ok ? { kind: "started", head: prepared.value.head } : failed("commandRefused");
}

export type AutoReviewDeps = {
  settings: () => AutoReviewSettings;
  /** Whether a start may run now: a command saved that this run of the app runs. */
  ready: () => boolean;
  /** What the reader confirmed in main's dialog (`consent.ts`), and the line main would run. */
  consent: () => AutoReviewConsent | null;
  line: () => string | null;
  record: { read: () => AutoReviewRecord; write: (record: AutoReviewRecord) => void };
  /** The latest run of the reader's command for each target this launch. */
  runs: () => readonly CommandRun[];
  press: (candidate: AutoReviewCandidate) => Promise<AutoPressOutcome>;
  teller: Pick<Teller, "started">;
  /** Tells the window the status changed (`queue-watch:changed`). */
  changed: () => void;
  now: () => Date;
};

export type AutoReviewer = {
  consider: WatchDeps["consider"];
  status: () => AutoReviewStatus;
};

/** The latest run of `pr`, as the one-at-a-time rule reads one. */
function runOf(runs: readonly CommandRun[], pr: PullRequest): AutoRun | null {
  const key = pullRequestKey(pr);
  const run = runs.find(
    (each) => each.target.kind === "pullRequest" && pullRequestKey(each.target.pullRequest) === key,
  );
  if (run === undefined) {
    return null;
  }
  return { startedAt: Date.parse(run.startedAt), failed: runFailed(run.state) };
}

function runFailed(state: CommandRun["state"]): boolean {
  switch (state.kind) {
    case "running":
    case "stopping":
      return false;
    case "exited":
      return state.code !== 0;
    case "envStartedNothing":
    case "signalled":
    case "didNotStart":
    case "unsafePath":
      return true;
  }
}

export function createAutoReviewer(deps: AutoReviewDeps): AutoReviewer {
  let starting = false;

  const start = async (candidate: AutoReviewCandidate): Promise<void> => {
    // Taken before the run starts, so the stage tells this press's run from an earlier one.
    const at = deps.now();
    starting = true;
    try {
      const outcome = await deps.press(candidate);
      const record = deps.record.read();
      switch (outcome.kind) {
        case "started":
          deps.record.write(autoReviewStarted(record, candidate, outcome.head, at));
          deps.teller.started(autoReviewText(candidate.item.pullRequest, candidate.item.title));
          break;
        case "failed":
          deps.record.write(autoReviewFailed(record, outcome.skip, deps.now()));
          break;
      }
    } catch (error) {
      console.error("Reviewing a pull request automatically failed:", error);
    } finally {
      starting = false;
    }
    deps.changed();
  };

  return {
    consider: (told, queue, recents) => {
      const settings = deps.settings();
      if (
        told.length === 0 ||
        !deps.ready() ||
        !autoReviewAllowed(settings, deps.consent(), deps.line())
      ) {
        return;
      }
      const runs = deps.runs();
      const step = autoReviewStep({
        record: deps.record.read(),
        told,
        queue,
        recents,
        settings,
        runOf: (pr) => runOf(runs, pr),
        starting,
        now: deps.now(),
      });
      deps.record.write(step.next);
      if (step.start !== null) {
        void start(step.start);
      } else if (step.skipped.length > 0) {
        deps.changed();
      }
    },
    status: () => {
      const record = deps.record.read();
      return {
        today: startedToday(record, deps.now()),
        last: record.last,
        lastSkip: record.lastSkip,
        consent: deps.consent(),
      };
    },
  };
}
