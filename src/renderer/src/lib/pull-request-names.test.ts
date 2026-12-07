import { describe, expect, it } from "vitest";
import type { PullRequest } from "../../../shared/pull-request";
import {
  openPullRequestHint,
  pendingDraftsBadge,
  pendingDraftsSentence,
  pullRequestName,
  pullRequestNumber,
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
    expect(reviewRangeLabel(PR, "origin/main", "3f2a9c1d".padEnd(40, "0"))).toBe(
      "#482 · origin/main → 3f2a9c1",
    );
    expect(reviewRangeLabel(null, "main", "feature")).toBe("main → feature");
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
