import { describe, expect, it } from "vitest";
import type { PullRequest } from "../../../shared/pull-request";
import { pullRequestInfo } from "../stores/__fixtures__/github";
import {
  openPullRequestHint,
  pendingDraftsBadge,
  pendingDraftsSentence,
  pullRequestBranches,
  pullRequestFactsLine,
  pullRequestName,
  pullRequestNumber,
  pullRequestStateWords,
  reviewRangeLabel,
} from "./pull-request-names";

const PR: PullRequest = { host: "github.com", owner: "acme", repo: "widget", number: 482 };

describe("pull request names", () => {
  it("names it by number, by repository and number, and in a tooltip", () => {
    expect(pullRequestNumber(PR)).toBe("#482");
    expect(pullRequestName(PR)).toBe("acme/widget #482");
    expect(openPullRequestHint(PR)).toBe("Open acme/widget#482 on GitHub");
  });

  it("leads the rail's range with the number, and leaves a review of no pull request as it was", () => {
    expect(reviewRangeLabel(PR, "origin/main", "3f2a9c1d".padEnd(40, "0"), null)).toBe(
      "#482 · origin/main → 3f2a9c1",
    );
    expect(reviewRangeLabel(null, "main", "feature", null)).toBe("main → feature");
  });

  it("names the rail's pull request by its branches once GitHub has named both", () => {
    const sha = "3f2a9c1d".padEnd(40, "0");
    expect(reviewRangeLabel(PR, "origin/main", sha, pullRequestInfo())).toBe(
      "#482 · ws-queue into main",
    );
    expect(reviewRangeLabel(PR, "origin/main", sha, pullRequestInfo({ headOwner: "sam" }))).toBe(
      "#482 · sam:ws-queue into main",
    );
    expect(reviewRangeLabel(PR, "origin/main", sha, pullRequestInfo({ base: null }))).toBe(
      "#482 · origin/main → 3f2a9c1",
    );
    expect(reviewRangeLabel(PR, "origin/main", sha, pullRequestInfo({ headRef: null }))).toBe(
      "#482 · origin/main → 3f2a9c1",
    );
  });

  it("counts pending drafts in words, one and many", () => {
    expect(pendingDraftsSentence(1, true)).toBe(
      "1 comment pending on GitHub, visible only to you.",
    );
    expect(pendingDraftsSentence(3, true)).toBe(
      "3 comments pending on GitHub, visible only to you.",
    );
  });

  it("does not vouch for drafts GitHub could not confirm just now", () => {
    expect(pendingDraftsSentence(3, false)).toBe("3 comments pending on GitHub, as last checked.");
  });

  it("badges a recents row with the count alone", () => {
    expect(pendingDraftsBadge(3)).toBe("3 pending");
  });
});

describe("what GitHub says about a pull request", () => {
  const NOW = new Date("2026-12-07T12:00:00Z");

  it("says the state in GitHub's words, with how long ago it closed or merged", () => {
    expect(pullRequestStateWords(pullRequestInfo(), NOW)).toBe("Open");
    expect(pullRequestStateWords(pullRequestInfo({ draft: true }), NOW)).toBe("Draft");
    expect(
      pullRequestStateWords(
        pullRequestInfo({ state: "merged", mergedAt: "2026-12-04T12:00:00Z" }),
        NOW,
      ),
    ).toBe("Merged 3d ago");
    expect(
      pullRequestStateWords(
        pullRequestInfo({ state: "closed", closedAt: "2026-12-07T10:00:00Z" }),
        NOW,
      ),
    ).toBe("Closed 2h ago");
    expect(
      pullRequestStateWords(
        pullRequestInfo({ state: "merged", mergedAt: "2026-12-07T11:59:30Z" }),
        NOW,
      ),
    ).toBe("Merged just now");
    expect(pullRequestStateWords(pullRequestInfo({ state: "closed" }), NOW)).toBe("Closed");
  });

  it("names the branches the way GitHub's page does, a fork's head with its owner", () => {
    expect(pullRequestBranches(pullRequestInfo())).toBe("into main from ws-queue");
    expect(pullRequestBranches(pullRequestInfo({ headOwner: "sam" }))).toBe(
      "into main from sam:ws-queue",
    );
    expect(pullRequestBranches(pullRequestInfo({ base: null }))).toBe("from ws-queue");
    expect(pullRequestBranches(pullRequestInfo({ headRef: null }))).toBe("into main");
    expect(pullRequestBranches(pullRequestInfo({ base: null, headRef: null }))).toBeNull();
  });

  it("joins state, author and branches, leaving out what GitHub did not give", () => {
    expect(pullRequestFactsLine(pullRequestInfo(), NOW)).toBe(
      "Open · mira · into main from ws-queue",
    );
    expect(pullRequestFactsLine(pullRequestInfo({ author: null, draft: true }), NOW)).toBe(
      "Draft · into main from ws-queue",
    );
  });
});
