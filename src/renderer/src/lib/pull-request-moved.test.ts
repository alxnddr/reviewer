import { describe, expect, it } from "vitest";
import type { GitHubComparison } from "../../../shared/github-ipc";
import { githubPullRequestOf } from "../../../shared/pull-request";
import type { PullRequestWorktree } from "../../../shared/pull-request-ipc";
import { SETTINGS_DEFAULTS } from "../../../shared/settings";
import { pullRequestInfo } from "../stores/__fixtures__/github";
import type { Loadable } from "../stores/pull-request-facts";
import {
  fetchWaitsFor,
  movedProgress,
  pullRequestMoved,
  reReviewPrompt,
  sessionWorktree,
  type PullRequestMovedInput,
} from "./pull-request-moved";

// The overview's "the pull request moved" line: every state the identity block can be in once a
// review's commit and GitHub's head are both known, and the ones where it says nothing.

const PR = githubPullRequestOf({ owner: "Acme", repo: "Widget" }, 42);
const REVIEWED = "1".repeat(40);
const HEAD = "2".repeat(40);
const WORKTREE_PATH = "/Users/me/Library/Application Support/Reviewer/worktrees/acme/widget-42";

function worktree(overrides: Partial<PullRequestWorktree> = {}): PullRequestWorktree {
  return {
    path: WORKTREE_PATH,
    pullRequest: githubPullRequestOf({ owner: "acme", repo: "widget" }, 42),
    checkout: "/Users/me/code/widget",
    head: REVIEWED,
    changes: "none",
    branch: null,
    locked: null,
    ...overrides,
  };
}

function compared(value: GitHubComparison): Loadable<GitHubComparison> {
  return { phase: "loaded", value, fetchedAt: 0 };
}

const AHEAD_3 = compared({ status: "ahead", aheadBy: 3, behindBy: 0 });

function input(overrides: Partial<PullRequestMovedInput> = {}): PullRequestMovedInput {
  return {
    reviewedHead: REVIEWED,
    info: { phase: "loaded", value: pullRequestInfo({ head: HEAD }), fetchedAt: 0 },
    compare: AHEAD_3,
    worktree: worktree(),
    ...overrides,
  };
}

describe("pullRequestMoved", () => {
  it("says nothing when the head is the commit the review read", () => {
    expect(
      pullRequestMoved(
        input({
          info: { phase: "loaded", value: pullRequestInfo({ head: REVIEWED }), fetchedAt: 0 },
        }),
      ),
    ).toBeNull();
  });

  it("says nothing until GitHub's facts are loaded, or for a review with no recorded commit", () => {
    expect(pullRequestMoved(input({ info: null }))).toBeNull();
    expect(pullRequestMoved(input({ info: { phase: "loading" } }))).toBeNull();
    expect(
      pullRequestMoved(input({ info: { phase: "failed", failure: { code: "network" } } })),
    ).toBeNull();
    expect(pullRequestMoved(input({ reviewedHead: null }))).toBeNull();
  });

  it("waits for the compare rather than drawing a line that changes its words", () => {
    expect(pullRequestMoved(input({ compare: null }))).toBeNull();
    expect(pullRequestMoved(input({ compare: { phase: "loading" } }))).toBeNull();
  });

  it("counts the commits pushed on top, naming nobody, and offers the fetch", () => {
    expect(pullRequestMoved(input())).toEqual({
      sentence: "3 commits were pushed after this review.",
      fetched: false,
      fetch: { base: "main" },
      reReview: false,
      head: HEAD,
    });
    expect(
      pullRequestMoved(
        input({
          info: {
            phase: "loaded",
            value: pullRequestInfo({ head: HEAD }),
            fetchedAt: 0,
          },
          compare: compared({ status: "ahead", aheadBy: 1, behindBy: 0 }),
        }),
      )?.sentence,
    ).toBe("1 commit was pushed after this review.");
  });

  it("says force-pushed only for histories that diverged", () => {
    expect(
      pullRequestMoved(
        input({ compare: compared({ status: "diverged", aheadBy: 2, behindBy: 4 }) }),
      ),
    ).toMatchObject({
      sentence: "The pull request was force-pushed after this review.",
      fetch: { base: "main" },
    });
  });

  it("says GitHub's head is older, and offers nothing, when the review read commits past it", () => {
    expect(
      pullRequestMoved(input({ compare: compared({ status: "behind", aheadBy: 0, behindBy: 2 }) })),
    ).toEqual({
      sentence: "GitHub has the pull request at 2222222, an older commit than this review read.",
      fetched: false,
      fetch: null,
      reReview: false,
      head: HEAD,
    });
    expect(
      pullRequestMoved(
        input({
          compare: compared({ status: "behind", aheadBy: 0, behindBy: 2 }),
          worktree: worktree({ head: HEAD }),
        }),
      )?.reReview,
    ).toBe(false);
  });

  it("names GitHub's head and claims no push when the compare could not be read", () => {
    expect(
      pullRequestMoved(input({ compare: { phase: "failed", failure: { code: "notFound" } } })),
    ).toMatchObject({
      sentence: "GitHub has the pull request at 2222222, not at the commit this review read.",
      fetch: { base: "main" },
    });
  });

  it("offers the re-review after a force-push once the worktree stands on the new head", () => {
    expect(
      pullRequestMoved(
        input({
          compare: compared({ status: "diverged", aheadBy: 2, behindBy: 4 }),
          worktree: worktree({ head: HEAD }),
        }),
      ),
    ).toMatchObject({ fetched: true, reReview: true });
  });

  it("says nothing when GitHub calls the two the same commit", () => {
    expect(
      pullRequestMoved(
        input({ compare: compared({ status: "identical", aheadBy: 0, behindBy: 0 }) }),
      ),
    ).toBeNull();
  });

  it("offers nothing for a closed or merged pull request, and still says it moved", () => {
    for (const state of ["closed", "merged"] as const) {
      expect(
        pullRequestMoved(
          input({
            info: { phase: "loaded", value: pullRequestInfo({ head: HEAD, state }), fetchedAt: 0 },
          }),
        ),
      ).toEqual({
        sentence: "3 commits were pushed after this review. It does not cover them.",
        fetched: false,
        fetch: null,
        reReview: false,
        head: HEAD,
      });
    }
  });

  it("says it, not them, of the one commit pushed after a review with no fetch to offer", () => {
    expect(
      pullRequestMoved(
        input({
          worktree: null,
          compare: compared({ status: "ahead", aheadBy: 1, behindBy: 0 }),
        }),
      )?.sentence,
    ).toBe("1 commit was pushed after this review. It does not cover it.");
  });

  it("offers no fetch to a session that does not read the pull request's worktree", () => {
    expect(pullRequestMoved(input({ worktree: null }))).toEqual({
      sentence: "3 commits were pushed after this review. It does not cover them.",
      fetch: null,
      reReview: false,
      fetched: false,
      head: HEAD,
    });
    expect(
      pullRequestMoved(
        input({
          worktree: null,
          compare: compared({ status: "diverged", aheadBy: 2, behindBy: 4 }),
        }),
      )?.sentence,
    ).toBe("The pull request was force-pushed after this review.");
  });

  it("offers no fetch when GitHub names no base branch git would take", () => {
    expect(
      pullRequestMoved(
        input({
          info: {
            phase: "loaded",
            value: pullRequestInfo({ head: HEAD, base: null }),
            fetchedAt: 0,
          },
        }),
      )?.fetch,
    ).toBeNull();
  });

  it("once the worktree stands on GitHub's head, says so and offers the re-review instead", () => {
    expect(pullRequestMoved(input({ worktree: worktree({ head: HEAD }) }))).toEqual({
      sentence: "3 commits were pushed after this review.",
      fetched: true,
      fetch: null,
      reReview: true,
      head: HEAD,
    });
  });
});

describe("sessionWorktree", () => {
  it("finds the worktree the session reads, in GitHub's case-insensitive sense", () => {
    const row = worktree();
    expect(sessionWorktree([row], WORKTREE_PATH, PR)).toBe(row);
  });

  it("finds none for another directory, another pull request, or a list not loaded", () => {
    expect(sessionWorktree([worktree()], "/Users/me/code/widget", PR)).toBeNull();
    expect(sessionWorktree([worktree()], WORKTREE_PATH, { ...PR, number: 43 })).toBeNull();
    expect(sessionWorktree([worktree()], WORKTREE_PATH, { ...PR, repo: "gadget" })).toBeNull();
    expect(sessionWorktree(null, WORKTREE_PATH, PR)).toBeNull();
  });
});

describe("reReviewPrompt", () => {
  it("asks for the commits since the reviewed one, in the worktree, with the default template", () => {
    const prompt = reReviewPrompt(
      SETTINGS_DEFAULTS.pullRequestReReviewPrompt,
      PR,
      worktree({ head: HEAD }),
      "main",
      REVIEWED,
      HEAD,
    );
    expect(prompt).toContain(`since ${REVIEWED}`);
    expect(prompt).toContain(`--repo "${WORKTREE_PATH}" --base ${REVIEWED}`);
    expect(prompt).toContain("https://github.com/Acme/Widget/pull/42");
  });

  it("fills {head} and {base} too", () => {
    expect(reReviewPrompt("{base} {head}", PR, worktree(), "main", REVIEWED, HEAD)).toBe(
      `main ${HEAD}`,
    );
  });
});

describe("fetchWaitsFor", () => {
  const ABOUT = "https://github.com/acme/widget/pull/42";

  it("says Fetch waits while another pull request's fetch runs, or the dialog is busy", () => {
    const other = { phase: "fetching", about: "https://github.com/acme/widget/pull/7" } as const;
    expect(fetchWaitsFor(other, ABOUT, false)).toBe(
      "Waits for the fetch of another pull request to finish.",
    );
    expect(fetchWaitsFor(null, ABOUT, true)).toBe(
      "Waits for Review Pull Request… to finish what it is doing.",
    );
  });

  it("has no reason for its own fetch running, a failed one, or nothing running", () => {
    expect(fetchWaitsFor({ phase: "fetching", about: ABOUT }, ABOUT, false)).toBeNull();
    expect(
      fetchWaitsFor(
        {
          phase: "failed",
          about: "https://github.com/acme/widget/pull/7",
          failure: { code: "noCheckout" },
        },
        ABOUT,
        false,
      ),
    ).toBeNull();
    expect(fetchWaitsFor(null, ABOUT, false)).toBeNull();
  });
});

describe("movedProgress", () => {
  const progress = (overrides: Partial<PullRequestMovedInput>): string => {
    const { worktree: _, ...rest } = input(overrides);
    return movedProgress(rest);
  };

  it("is unknown while GitHub's facts are on their way", () => {
    expect(progress({ info: null })).toBe("unknown");
    expect(progress({ info: { phase: "loading" } })).toBe("unknown");
  });

  it("is awaited once the head is known to differ and the compare is on its way", () => {
    expect(progress({ compare: null })).toBe("awaited");
    expect(progress({ compare: { phase: "loading" } })).toBe("awaited");
  });

  it("is settled once the compare answers, or with nothing to wait for", () => {
    expect(progress({})).toBe("settled");
    expect(progress({ compare: { phase: "failed", failure: { code: "notFound" } } })).toBe(
      "settled",
    );
    expect(progress({ reviewedHead: null, info: null })).toBe("settled");
    expect(progress({ info: { phase: "failed", failure: { code: "network" } } })).toBe("settled");
    expect(
      progress({
        info: { phase: "loaded", value: pullRequestInfo({ head: REVIEWED }), fetchedAt: 0 },
        compare: null,
      }),
    ).toBe("settled");
  });
});
