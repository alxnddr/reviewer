import type {
  GitHubFailure,
  GitHubPullRequestInfo,
  GitHubQueueItem,
} from "../../../shared/github-ipc";
import {
  parsePullRequestArg,
  samePullRequest,
  type GitHubPullRequest,
} from "../../../shared/pull-request";
import type { RecentReview } from "../../../shared/review-ipc";
import {
  queueReviews,
  stageOf,
  standingOf,
  type QueuePress,
  type QueueRow,
  type QueueRun,
  type QueueStage,
} from "../../../shared/review-queue";
import type { Loadable } from "../stores/pull-request-facts";
import { stageLine, type StageLine } from "./review-queue";

export type StartField =
  | { kind: "empty" }
  | { kind: "query"; text: string }
  | { kind: "pullRequest"; pr: GitHubPullRequest };

export function readStartField(text: string): StartField {
  if (text.trim() === "") {
    return { kind: "empty" };
  }
  const parsed = parsePullRequestArg(text);
  return parsed.ok && parsed.arg.kind === "pullRequest"
    ? { kind: "pullRequest", pr: parsed.arg.pullRequest }
    : { kind: "query", text };
}

export type PullRequestState = GitHubPullRequestInfo["state"];

export type PastedPullRequest =
  | { kind: "queued"; rows: readonly QueueRow[] }
  | { kind: "unconnected"; pr: GitHubPullRequest }
  | { kind: "reading"; pr: GitHubPullRequest }
  | { kind: "failed"; pr: GitHubPullRequest; failure: GitHubFailure }
  | { kind: "row"; row: QueueRow; state: PullRequestState };

export type PastedEntry = Exclude<PastedPullRequest, { kind: "queued" }>;

export type PastedInputs = {
  connected: boolean;
  rows: readonly QueueRow[];
  info: Loadable<GitHubPullRequestInfo> | null;
  recents: readonly RecentReview[];
  press: QueuePress | null;
  run: QueueRun | null;
  now: number;
};

export function pastedPullRequest(pr: GitHubPullRequest, inputs: PastedInputs): PastedPullRequest {
  if (!inputs.connected) {
    return { kind: "unconnected", pr };
  }
  const queued = inputs.rows.filter((row) => samePullRequest(row.item.pullRequest, pr));
  if (queued.length > 0) {
    return { kind: "queued", rows: queued };
  }
  const info = inputs.info;
  if (info === null || info.phase === "idle" || info.phase === "loading") {
    return { kind: "reading", pr };
  }
  if (info.phase === "failed") {
    return { kind: "failed", pr, failure: info.failure };
  }
  return {
    kind: "row",
    row: pastedRow(pr, info.value, info.fetchedAt, inputs),
    state: info.value.state,
  };
}

function pastedRow(
  pr: GitHubPullRequest,
  info: GitHubPullRequestInfo,
  fetchedAt: number,
  inputs: PastedInputs,
): QueueRow {
  const item: GitHubQueueItem = {
    pullRequest: pr,
    title: info.title,
    author: info.author,
    draft: info.draft,
    updatedAt: new Date(fetchedAt).toISOString(),
    base: info.base,
    head: info.head,
    requested: true,
    mine: null,
    ...(info.authorAvatar === undefined ? {} : { avatar: info.authorAvatar }),
  };
  const reviews = queueReviews(item, inputs.recents);
  const standing = standingOf(item, reviews) ?? { kind: "review", again: false };
  const row = { item, reviews, standing };
  return { ...row, stage: stageOf(row, inputs.press, inputs.run, inputs.now) };
}

export function pastedLine(stage: QueueStage, state: PullRequestState, now: number): StageLine {
  if (stage.kind !== "requested") {
    return stageLine(stage, now);
  }
  return { text: stateWords(state), detail: null, mark: null };
}

function stateWords(state: PullRequestState): string {
  switch (state) {
    case "open":
      return "Open";
    case "closed":
      return "Closed";
    case "merged":
      return "Merged";
  }
}
