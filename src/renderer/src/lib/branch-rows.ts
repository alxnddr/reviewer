import type { BranchRow, BranchStage } from "../../../shared/local-branches";
import { countLabel } from "../../../shared/plural";
import type { QueuePressAction } from "../../../shared/review-queue";
import type { PressPlan } from "./agent-command-press";
import { named } from "./agent-command-words";
import type { StageLine } from "./review-queue";

// The start screen's branch rows in the window's words: the line each stage says, the one button it
// offers, and the search over the rows. The stage itself is `shared/local-branches.ts`'s.

export function branchStageLine(stage: BranchStage, now: number): StageLine {
  switch (stage.kind) {
    case "unreviewed":
      return { text: "Not reviewed", detail: null, mark: null };
    case "agentWorking":
      return {
        text: "Reviewing",
        detail: minutesSince(stage.pressedAt, now),
        mark: "spinner",
      };
    case "ready": {
      const summary = stage.review.summary;
      const findings =
        summary === null || summary.comments === 0
          ? "no findings"
          : countLabel(summary.comments, "finding");
      return { text: "Review ready", detail: findings, mark: null };
    }
    case "reading":
      return {
        text: stage.total > 0 ? `${stage.read} of ${stage.total} read` : "Reading",
        detail: null,
        mark: "ring",
      };
    case "reviewed":
      return { text: "Reviewed", detail: null, mark: null };
    case "newCommits":
      return { text: "New commits", detail: null, mark: null };
  }
}

function minutesSince(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  return minutes < 1 ? "just now" : `${minutes} min`;
}

/** A branch row's one button: a press, quiet while an agent is thought to be at work or the tip is
 * read, or the review opened. */
export type BranchButton =
  | { kind: "press"; action: QueuePressAction; label: string; quiet: boolean }
  | { kind: "open"; path: string; label: string; primary: boolean };

export function branchButton(stage: BranchStage): BranchButton {
  switch (stage.kind) {
    case "unreviewed":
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
    case "reviewed":
      return { kind: "press", action: { kind: "review" }, label: "Review again", quiet: true };
    case "ready":
      return { kind: "open", path: stage.review.path, label: "Read", primary: true };
    case "reading":
      return { kind: "open", path: stage.review.path, label: "Continue", primary: false };
  }
}

/** The press's tooltip: what it will do with the branch. */
export function branchPressHint(action: QueuePressAction, plan: PressPlan): string {
  const then = plan.kind === "run" ? `runs ${named(plan.name)}` : "copies a prompt for your agent";
  switch (action.kind) {
    case "review":
      return `Finds the branch's checkout and ${then} to review its commits.`;
    case "reReview":
      return `Finds the branch's checkout and ${then} to review what changed since the last review.`;
  }
}

/** The rows a query matches: every word somewhere in the branch's or the repository's name. */
export function filterBranchRows(rows: readonly BranchRow[], query: string): readonly BranchRow[] {
  const words = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
  if (words.length === 0) {
    return rows;
  }
  return rows.filter((row) => {
    const text = `${row.branch.name} ${row.repo.name}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
