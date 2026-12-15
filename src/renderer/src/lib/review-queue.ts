import type { BranchName } from "../../../shared/git";
import type { GitHubQueue, GitHubQueueMine } from "../../../shared/github-ipc";
import { samePullRequest, type PullRequest } from "../../../shared/pull-request";
import type { PreparedPullRequest } from "../../../shared/pull-request-ipc";
import type { RecentReview } from "../../../shared/review-ipc";
import {
  queueBandOf,
  queueReviews,
  standingOf,
  type QueueBandKind,
  type QueuePressAction,
  type QueueRow,
  type QueueStage,
  type QueueStanding,
} from "../../../shared/review-queue";
import { countLabel } from "../../../shared/plural";
import { promptFor } from "../../../shared/pull-request-prompt";

export type QueueBand = { kind: QueueBandKind; rows: readonly QueueRow[] };

const BAND_ORDER: readonly QueueBandKind[] = ["toRead", "toReview", "waiting"];

export function queueBands(rows: readonly QueueRow[]): QueueBand[] {
  return BAND_ORDER.map((kind) => ({
    kind,
    rows: rows.filter((row) => queueBandOf(row.stage) === kind),
  })).filter((band) => band.rows.length > 0);
}

export type QueueStackGroup = {
  key: string;
  number: number;
  size: number;
  trunk: BranchName | null;
  rows: readonly QueueRow[];
};

export type QueueEntry = { kind: "row"; row: QueueRow } | { kind: "stack"; stack: QueueStackGroup };

export type QueueEntryBand = { kind: QueueBandKind; entries: readonly QueueEntry[] };

function stackKey(row: QueueRow): string | null {
  const stack = row.item.stack ?? null;
  const pr = row.item.pullRequest;
  return stack === null ? null : `${pr.owner}/${pr.repo}#${stack.number}`.toLowerCase();
}

export function queueEntries(rows: readonly QueueRow[]): QueueEntry[] {
  const groups = new Map<string, QueueRow[]>();
  for (const row of rows) {
    const key = stackKey(row);
    if (key !== null) {
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
  }
  const entries: QueueEntry[] = [];
  const placed = new Set<string>();
  for (const row of rows) {
    const key = stackKey(row);
    const members = key === null ? [] : (groups.get(key) ?? []);
    const stack = row.item.stack ?? null;
    if (key === null || stack === null || members.length < 2) {
      entries.push({ kind: "row", row });
    } else if (!placed.has(key)) {
      placed.add(key);
      const sorted = members.toSorted(
        (a, b) => (a.item.stack?.position ?? 0) - (b.item.stack?.position ?? 0),
      );
      entries.push({
        kind: "stack",
        stack: { key, number: stack.number, size: stack.size, trunk: stack.trunk, rows: sorted },
      });
    }
  }
  return entries;
}

export function queueEntryBands(rows: readonly QueueRow[]): QueueEntryBand[] {
  const bandOf = (entry: QueueEntry): QueueBandKind => {
    const members = entry.kind === "row" ? [entry.row] : entry.stack.rows;
    const kinds = new Set(members.map((row) => queueBandOf(row.stage)));
    return BAND_ORDER.find((kind) => kinds.has(kind)) ?? "waiting";
  };
  const entries = queueEntries(rows);
  return BAND_ORDER.map((kind) => ({
    kind,
    entries: entries.filter((entry) => bandOf(entry) === kind),
  })).filter((band) => band.entries.length > 0);
}

export type StackPress = {
  each: readonly { row: QueueRow; action: QueueAction }[];
  whole: { top: QueueRow; trunk: BranchName; position: number; size: number } | null;
};

export function stackPress(group: QueueStackGroup): StackPress | null {
  const each = group.rows.flatMap((row) => {
    const button = stageButton(row.stage);
    return button?.kind === "press" && !button.quiet ? [{ row, action: button.action }] : [];
  });
  if (each.length === 0) {
    return null;
  }
  const top = group.rows.at(-1);
  const whole =
    top === undefined || group.trunk === null
      ? null
      : {
          top,
          trunk: group.trunk,
          position: top.item.stack?.position ?? group.rows.length,
          size: group.size,
        };
  return { each, whole };
}

export function bandLabel(kind: QueueBandKind): string {
  switch (kind) {
    case "toRead":
      return "To read";
    case "toReview":
      return "To review";
    case "waiting":
      return "Waiting on others";
  }
}

export type StageLine = {
  text: string;
  detail: string | null;
  mark: "ring" | "spinner" | null;
};

export function stageLine(stage: QueueStage, now: number): StageLine {
  switch (stage.kind) {
    case "requested":
      return {
        text: stage.again ? "Requested again" : "Review requested",
        detail: null,
        mark: null,
      };
    case "newCommits":
      return { text: "New commits since your review", detail: null, mark: null };
    case "agentWorking":
      return {
        text: "Your agent is reviewing",
        detail: minutesSince(stage.pressedAt, now),
        mark: "spinner",
      };
    case "ready":
      return { text: "Review ready", detail: findingsCount(stage.review), mark: null };
    case "reading":
      return {
        text: stage.total > 0 ? `${stage.read} of ${stage.total} files read` : "Reading",
        detail: null,
        mark: "ring",
      };
    case "draftsPending":
      return {
        text: `${countLabel(stage.drafts, "draft")} pending on GitHub`,
        detail: null,
        mark: null,
      };
    case "waiting":
      return { text: waitingWords(stage.mine), detail: null, mark: null };
  }
}

function minutesSince(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  return minutes < 1 ? "just now" : `${minutes} min`;
}

function findingsCount(review: RecentReview): string {
  const summary = review.summary;
  if (summary === null || summary.comments === 0) {
    return "No findings";
  }
  const findings = countLabel(summary.comments, "finding");
  return summary.blocking > 0 ? `${findings}, ${summary.blocking} blocking` : findings;
}

function waitingWords(mine: GitHubQueueMine["state"] | null): string {
  switch (mine) {
    case "approved":
      return "You approved";
    case "changesRequested":
      return "You asked for changes";
    case "commented":
      return "You commented";
    case "dismissed":
      return "Your review was dismissed";
    case null:
      return "Waiting on the author";
  }
}

export type StageButton =
  | { kind: "press"; action: QueueAction; label: string; quiet: boolean }
  | { kind: "open"; path: string; label: string; primary: boolean }
  | { kind: "finish"; label: string };

export function stageButton(stage: QueueStage): StageButton | null {
  switch (stage.kind) {
    case "requested":
      return { kind: "press", action: { kind: "review" }, label: "Review", quiet: false };
    case "newCommits":
      return {
        kind: "press",
        action: { kind: "reReview", since: stage.since },
        label: "Re-review",
        quiet: false,
      };
    case "agentWorking":
      return { kind: "press", action: stage.action, label: "Review again", quiet: true };
    case "ready":
      return { kind: "open", path: stage.review.path, label: "Read", primary: true };
    case "reading":
      return { kind: "open", path: stage.review.path, label: "Continue", primary: false };
    case "draftsPending":
      return { kind: "finish", label: "Finish on GitHub" };
    case "waiting":
      return null;
  }
}

export function queueActionFor(
  queue: GitHubQueue | null,
  recents: readonly RecentReview[],
  pr: PullRequest,
): QueueAction {
  const item = queue?.items.find((queued) => samePullRequest(queued.pullRequest, pr));
  const standing = item === undefined ? null : standingOf(item, queueReviews(item, recents));
  return (standing === null ? null : queueAction(standing)) ?? { kind: "review" };
}

export type QueueAction = QueuePressAction;

export function queueAction(standing: QueueStanding): QueueAction | null {
  switch (standing.kind) {
    case "review":
      return { kind: "review" };
    case "reReview":
      return { kind: "reReview", since: standing.since };
    case "inProgress":
    case "waiting":
      return null;
  }
}

export function queuePrompt(
  pr: PullRequest,
  prepared: PreparedPullRequest,
  history: string,
  template: string,
): string {
  return promptFor(template, pr, prepared, history);
}
