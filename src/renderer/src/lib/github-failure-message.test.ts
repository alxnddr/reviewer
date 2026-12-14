import { describe, expect, it } from "vitest";
import type { GitHubFailure } from "../../../shared/github-ipc";
import type { GitHubPostFailure } from "../../../shared/github-posting";
import {
  githubFailureMessage,
  githubPostFailureMessage,
  githubUncheckedReason,
  postStoppedMessage,
  settingsLinkParts,
} from "./github-failure-message";
import type { GitHubReader } from "./github-connection";
import type { StopTally } from "./github-posting";

// Every code has a sentence and a clause, and neither ever claims a pull request does not exist
// — a repository gh's sign-in cannot reach answers the same as one that is gone.

const GH: GitHubReader = { kind: "gh", login: "sam" };

const EVERY_FAILURE: GitHubFailure[] = [
  { code: "noToken" },
  { code: "rateLimited", resetAt: Date.UTC(2026, 9, 3, 14, 32) },
  { code: "notFound" },
  { code: "unauthorized" },
  { code: "forbidden" },
  { code: "unprocessable" },
  { code: "tooLarge" },
  { code: "unavailable", status: 503 },
  { code: "timeout" },
  { code: "network" },
  { code: "badResponse", status: null },
  { code: "unexpected" },
];

const POST_ONLY: GitHubPostFailure[] = [
  { code: "headMoved", head: "a".repeat(40) },
  { code: "pendingReviewConflict" },
  { code: "lineNotInDiff" },
  { code: "notPullRequest" },
  { code: "notPostable" },
  { code: "changedSinceShown" },
  { code: "alreadySubmitted" },
  { code: "notPending" },
  { code: "noRecord" },
];

describe("the sentences", () => {
  it("say something for every code, and never name a token", () => {
    for (const failure of EVERY_FAILURE) {
      for (const text of [
        githubFailureMessage(failure),
        githubUncheckedReason(failure),
        githubPostFailureMessage(failure, GH),
      ]) {
        expect(text.length, failure.code).toBeGreaterThan(10);
        expect(text, failure.code).not.toMatch(/token/u);
      }
    }
    for (const failure of POST_ONLY) {
      expect(githubPostFailureMessage(failure, GH).length, failure.code).toBeGreaterThan(10);
    }
  });

  it("name the reset of a spent limit as a time of day, as gh's limit", () => {
    const failure = EVERY_FAILURE[1] as GitHubFailure;
    expect(githubFailureMessage(failure)).toMatch(
      /through gh is used up. It resets at .*\d{1,2}:\d{2}/u,
    );
    expect(githubUncheckedReason(failure)).toMatch(/until .*\d{1,2}:\d{2}/u);
  });

  it("read notFound as private, renamed or deleted — never assert which", () => {
    for (const text of [
      githubFailureMessage({ code: "notFound" }),
      githubUncheckedReason({ code: "notFound" }),
    ]) {
      expect(text).toContain("private, renamed or deleted");
      expect(text).not.toMatch(/does not exist|a private repository/u);
    }
  });

  it("tell a reader whose answer never arrived that posting again cannot duplicate", () => {
    for (const code of ["timeout", "network"] as const) {
      expect(githubPostFailureMessage({ code }, GH)).toMatch(/will not post it twice/u);
    }
  });

  it("say gh's sign-in was not accepted, and gh auth login, for a 401", () => {
    expect(githubPostFailureMessage({ code: "unauthorized" }, GH)).toBe(
      "gh's sign-in stopped working. Run gh auth login in Terminal.",
    );
    expect(githubFailureMessage({ code: "unauthorized" })).toBe(
      "GitHub did not accept gh's sign-in. Run gh auth login in Terminal.",
    );
  });

  it("say gh auth refresh for a 403, and that SSO may be why without saying it is", () => {
    expect(githubPostFailureMessage({ code: "forbidden" }, GH)).toBe(
      "GitHub refused the request made through gh. Run gh auth refresh in Terminal, then post again. If an organization owns the repository, it may require gh's sign-in to be authorized for its single sign-on.",
    );
  });

  it("name gh's account for what GitHub did not show", () => {
    expect(githubPostFailureMessage({ code: "notFound" }, GH)).toBe(
      "GitHub has nothing there that sam can see. gh's sign-in may not reach this repository, or the pull request was moved or deleted.",
    );
  });

  it("tell the reader what to do for the unexpected, not where a log is", () => {
    const text = githubFailureMessage({ code: "unexpected" });
    expect(text).toContain("Try again");
    expect(text).not.toMatch(/log/iu);
  });
});

describe("settingsLinkParts", () => {
  it("splits a sentence around the place a link opens, and leaves one that names none", () => {
    expect(settingsLinkParts(githubPostFailureMessage({ code: "noToken" }, GH))).toEqual({
      before:
        "Reviewer can't post to this pull request as you: gh is not signed in. Connect it in ",
      after: ".",
    });
    expect(settingsLinkParts("GitHub did not answer in time.")).toBeNull();
  });
});

describe("the line for a post that stopped", () => {
  const SIGN_IN_LOST: GitHubPostFailure = { code: "unauthorized" };
  const WAY_OUT = "Run gh auth login in Terminal.";
  /** Where the comments a stopped post was asked about stand. */
  const tally = (onGitHub: number, notPosted: number, neverTried: number): StopTally => ({
    onGitHub,
    notPosted,
    neverTried,
  });

  it("says nothing was posted when gh's sign-in stopped a batch with none of it on GitHub", () => {
    expect(postStoppedMessage(SIGN_IN_LOST, tally(0, 3, 0), GH)).toBe(
      `gh's sign-in stopped working, so nothing was posted. ${WAY_OUT}`,
    );
    expect(postStoppedMessage(SIGN_IN_LOST, tally(0, 1, 2), GH)).toBe(
      `gh's sign-in stopped working, so nothing was posted. ${WAY_OUT}`,
    );
  });

  it("says the comment was not posted when gh's sign-in refused one comment's Post", () => {
    expect(postStoppedMessage(SIGN_IN_LOST, tally(0, 1, 0), GH)).toBe(
      `gh's sign-in stopped working, so the comment was not posted. ${WAY_OUT}`,
    );
  });

  it("says how many are on GitHub and that the others are not, when every one was tried", () => {
    expect(postStoppedMessage(SIGN_IN_LOST, tally(2, 1, 0), GH)).toBe(
      `2 of 3 comments are on GitHub. The other one is not. gh's sign-in stopped working. ${WAY_OUT}`,
    );
    // A comment GitHub's diff refused earlier is one of the others too.
    expect(postStoppedMessage(SIGN_IN_LOST, tally(2, 2, 0), GH)).toBe(
      `2 of 4 comments are on GitHub. The other 2 are not. gh's sign-in stopped working. ${WAY_OUT}`,
    );
    expect(postStoppedMessage(SIGN_IN_LOST, tally(1, 2, 0), GH)).toBe(
      `1 of 3 comments is on GitHub. The other 2 are not. gh's sign-in stopped working. ${WAY_OUT}`,
    );
  });

  it("says how many were never tried when it stopped before some", () => {
    expect(postStoppedMessage(SIGN_IN_LOST, tally(1, 0, 2), GH)).toBe(
      `1 of 3 comments is on GitHub. The other 2 were never tried. gh's sign-in stopped working. ${WAY_OUT}`,
    );
    expect(postStoppedMessage(SIGN_IN_LOST, tally(2, 0, 1), GH)).toBe(
      `2 of 3 comments are on GitHub. The other one was never tried. gh's sign-in stopped working. ${WAY_OUT}`,
    );
    expect(postStoppedMessage(SIGN_IN_LOST, tally(1, 1, 1), GH)).toBe(
      `1 of 3 comments is on GitHub. 1 is not, and 1 was never tried. gh's sign-in stopped working. ${WAY_OUT}`,
    );
    expect(postStoppedMessage({ code: "network" }, tally(2, 2, 2), GH)).toBe(
      `2 of 6 comments are on GitHub. 2 are not, and 2 were never tried. ${githubPostFailureMessage({ code: "network" }, GH)}`,
    );
  });

  it("never says nothing was posted once one of them is on GitHub", () => {
    for (const [onGitHub, notPosted, neverTried] of [
      [1, 1, 0],
      [2, 1, 0],
      [1, 1, 1],
      [1, 0, 1],
      [2, 0, 0],
    ] as const) {
      expect(
        postStoppedMessage(SIGN_IN_LOST, tally(onGitHub, notPosted, neverTried), GH),
      ).not.toContain("nothing was posted");
    }
  });

  it("says the reason alone when every one is on GitHub", () => {
    expect(postStoppedMessage({ code: "timeout" }, tally(2, 0, 0), GH)).toBe(
      githubPostFailureMessage({ code: "timeout" }, GH),
    );
    expect(postStoppedMessage({ code: "submittedMeanwhile" }, tally(3, 0, 0), GH)).toBe(
      githubPostFailureMessage({ code: "submittedMeanwhile" }, GH),
    );
  });

  it("says any other failure that left none of them on GitHub in its own sentence", () => {
    expect(postStoppedMessage({ code: "forbidden" }, tally(0, 3, 0), GH)).toBe(
      githubPostFailureMessage({ code: "forbidden" }, GH),
    );
    expect(postStoppedMessage({ code: "network" }, tally(0, 1, 0), GH)).toBe(
      githubPostFailureMessage({ code: "network" }, GH),
    );
  });
});
