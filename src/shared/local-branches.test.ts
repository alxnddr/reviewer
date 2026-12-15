import { describe, expect, it } from "vitest";
import type { LocalBranchesResponse } from "./local-branches-ipc";
import { branchRows } from "./local-branches";
import type { RecentReview } from "./review-ipc";
import { AGENT_WORKING_MS, type QueuePress, type QueueRun } from "./review-queue";

// A branch's stage through the life a reader gives it: never reviewed, Review pressed, the review
// arriving, read to the end, then new commits on top.

const OLD_TIP = "a".repeat(40);
const TIP = "b".repeat(40);
const REPO = "/Users/me/code/app";
const APP_WORKTREE = "/Users/me/Library/Application Support/Reviewer/worktrees/local/app-1/feature";
const NOW = Date.parse("2026-12-14T12:00:00Z");
const PRESSED_AT = NOW - 10 * 60_000;

function scan(tip: string): LocalBranchesResponse {
  return {
    repos: [{ path: REPO, name: "app", defaultBranch: "main", base: "main", worktrees: [REPO] }],
    branches: [
      {
        repo: REPO,
        name: "feature",
        tip,
        committedAt: "2026-12-14T09:00:00Z",
        ahead: 3,
        checkedOutAt: null,
        appWorktree: APP_WORKTREE,
      },
    ],
    unreadable: [],
    scannedAt: "2026-12-14T12:00:00Z",
  };
}

function review(
  reviewedHead: string,
  options: { repoPath?: string; head?: string; read?: number; modified?: number } = {},
): RecentReview {
  return {
    path: `/rvw/${reviewedHead.slice(0, 4)}.reviewer`,
    modified: new Date(options.modified ?? NOW - 60_000).toISOString(),
    summary: {
      repoPath: options.repoPath ?? APP_WORKTREE,
      repoName: "feature",
      base: "main",
      head: options.head ?? "feature",
      title: "A review",
      comments: 2,
      blocking: 0,
      layers: 1,
      portable: false,
      verdict: null,
      pr: null,
      pending: 0,
      reviewedHead,
    },
    progress: options.read === undefined ? null : { read: options.read, total: 4 },
  };
}

function stageOf(
  tip: string,
  reviews: readonly RecentReview[],
  press: QueuePress | null = null,
  run: QueueRun | null = null,
  now = NOW,
) {
  return branchRows(
    scan(tip),
    reviews,
    () => press,
    () => run,
    now,
  )[0]?.stage;
}

const PRESS: QueuePress = { head: TIP, at: PRESSED_AT, action: { kind: "review" } };

describe("branchRows", () => {
  it("offers Review on a branch never reviewed, ignoring reviews of other branches and checkouts", () => {
    const elsewhere = [review(TIP, { head: "other" }), review(TIP, { repoPath: "/tmp/clone" })];
    expect(stageOf(TIP, elsewhere)).toEqual({ kind: "unreviewed" });
  });

  it("says the agent is working after a press at the tip, until its run ends or an hour passes", () => {
    expect(stageOf(TIP, [], PRESS)).toEqual({
      kind: "agentWorking",
      pressedAt: PRESSED_AT,
      action: { kind: "review" },
    });
    expect(stageOf(TIP, [], PRESS, { startedAt: PRESSED_AT, ended: true })).toEqual({
      kind: "unreviewed",
    });
    const late = PRESSED_AT + AGENT_WORKING_MS + 1;
    expect(stageOf(TIP, [], PRESS, null, late)).toEqual({ kind: "unreviewed" });
    // A run still out outlasts the hour.
    expect(stageOf(TIP, [], PRESS, { startedAt: PRESSED_AT, ended: false }, late)?.kind).toBe(
      "agentWorking",
    );
  });

  it("is ready when a review of the tip arrives, written in the reader's own checkout or main's worktree", () => {
    const arrived = review(TIP, { modified: NOW });
    expect(stageOf(TIP, [arrived], PRESS)).toEqual({ kind: "ready", review: arrived });
    const inCheckout = review(TIP, { repoPath: REPO });
    expect(stageOf(TIP, [inCheckout])).toEqual({ kind: "ready", review: inCheckout });
  });

  it("is reading once a file is read, and reviewed once every file is", () => {
    expect(stageOf(TIP, [review(TIP, { read: 1 })])).toMatchObject({
      kind: "reading",
      read: 1,
      total: 4,
    });
    expect(stageOf(TIP, [review(TIP, { read: 4 })])?.kind).toBe("reviewed");
  });

  it("offers Re-review since the commit the newest review read once the branch moved past it", () => {
    const reviews = [review(OLD_TIP, { read: 4 }), review("c".repeat(40), { modified: NOW - 1e7 })];
    expect(stageOf(TIP, reviews)).toEqual({ kind: "newCommits", since: OLD_TIP });
  });
});
