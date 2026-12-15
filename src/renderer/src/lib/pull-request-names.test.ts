import { describe, expect, it } from "vitest";
import type { PullRequest } from "../../../shared/pull-request";
import { pullRequestInfo } from "../stores/__fixtures__/github";
import {
  openPullRequestHint,
  pendingDraftsBadge,
  pendingDraftsSentence,
  githubTitleShown,
  pullRequestBranches,
  pullRequestFacts,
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

  describe("the rail's bar", () => {
    const BASE = "a23ed49".padEnd(40, "0");
    const HEAD = "b4cd1c4".padEnd(40, "0");

    it("names a pull request by its number and branches once GitHub has named both", () => {
      expect(reviewRangeLabel(PR, BASE, HEAD, pullRequestInfo())).toEqual(["#482", "ws-queue"]);
      expect(
        reviewRangeLabel(
          PR,
          BASE,
          HEAD,
          pullRequestInfo({ base: "release", baseIsDefault: false }),
        ),
      ).toEqual(["#482", "ws-queue → release"]);
    });

    it("names a pull request by its number alone until GitHub has said its branches", () => {
      expect(reviewRangeLabel(PR, BASE, HEAD, null)).toEqual(["#482"]);
    });

    it("names a pull request by its number alone when GitHub named one branch only", () => {
      expect(reviewRangeLabel(PR, BASE, HEAD, pullRequestInfo({ base: null }))).toEqual(["#482"]);
      expect(reviewRangeLabel(PR, BASE, HEAD, pullRequestInfo({ headRef: null }))).toEqual([
        "#482",
      ]);
    });

    it("names a review of no pull request by its range, base to head", () => {
      expect(reviewRangeLabel(null, "main", "feature", null)).toEqual(["main → feature"]);
      expect(reviewRangeLabel(null, BASE, HEAD, null)).toEqual(["a23ed49 → b4cd1c4"]);
    });
  });

  it("counts pending drafts in words, one and many", () => {
    expect(pendingDraftsSentence(1, true)).toBe("1 draft pending on GitHub, visible only to you.");
    expect(pendingDraftsSentence(3, true)).toBe("3 drafts pending on GitHub, visible only to you.");
  });

  it("does not vouch for drafts GitHub could not confirm just now", () => {
    expect(pendingDraftsSentence(3, false)).toBe("3 drafts pending on GitHub, as last checked.");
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

  it("names the head alone into the default branch, else head into base, the pair in full beside", () => {
    expect(pullRequestBranches(pullRequestInfo())).toEqual({
      shown: "ws-queue",
      full: "ws-queue → main",
    });
    expect(pullRequestBranches(pullRequestInfo({ headOwner: "sam" }))).toEqual({
      shown: "sam:ws-queue",
      full: "sam:ws-queue → main",
    });
    expect(
      pullRequestBranches(pullRequestInfo({ base: "release/2.1", baseIsDefault: false })),
    ).toEqual({ shown: "ws-queue → release/2.1", full: "ws-queue → release/2.1" });
    expect(pullRequestBranches(pullRequestInfo({ base: null }))?.shown).toBe("from ws-queue");
    expect(pullRequestBranches(pullRequestInfo({ headRef: null }))?.shown).toBe("into main");
    expect(pullRequestBranches(pullRequestInfo({ base: null, headRef: null }))).toBeNull();
  });

  it("joins state, author and branches, leaving out what GitHub did not give", () => {
    expect(pullRequestFacts(pullRequestInfo(), NOW)).toEqual(["Open", "mira", "ws-queue"]);
    expect(pullRequestFacts(pullRequestInfo({ author: null, draft: true }), NOW)).toEqual([
      "Draft",
      "ws-queue",
    ]);
  });
});

describe("githubTitleShown", () => {
  it("shows GitHub's title only when it differs from the agent's, trimmed and case-folded", () => {
    expect(githubTitleShown("Retry flaky uploads", "Add a shout() greeting")).toBe(true);
    expect(githubTitleShown("Retry the widget fetch", "Retry the widget fetch")).toBe(false);
    expect(githubTitleShown("  Retry the Widget fetch ", "retry the widget fetch")).toBe(false);
  });

  it("never shows an empty title", () => {
    expect(githubTitleShown("   ", "Retry the widget fetch")).toBe(false);
  });
});
