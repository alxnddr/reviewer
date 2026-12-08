import { describe, expect, it } from "vitest";
import type { GitHubFailure } from "../../../shared/github-ipc";
import type { GitHubPostFailure } from "../../../shared/github-posting";
import {
  githubFailureMessage,
  githubPostFailureMessage,
  githubUncheckedReason,
  inboxFailureMessage,
  postStoppedMessage,
  queueFailureMessage,
  settingsLinkParts,
  tokenRefusalMessage,
} from "./github-failure-message";
import type { GitHubReader } from "./github-connection";
import type { StopTally } from "./github-posting";

// Every code has a sentence and a clause, and neither ever claims a pull request does not exist
// — an unauthenticated call cannot tell that from a private repository.

const NOBODY: GitHubReader = { kind: "anonymous" };
const TOKEN: GitHubReader = { kind: "token" };
const GH: GitHubReader = { kind: "gh", login: "sam" };

const EVERY_FAILURE: GitHubFailure[] = [
  { code: "rateLimited", resetAt: Date.UTC(2026, 9, 3, 14, 32), scope: "anonymous" },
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

describe("githubFailureMessage", () => {
  it("says something for every code", () => {
    for (const failure of EVERY_FAILURE) {
      expect(githubFailureMessage(failure, NOBODY).length, failure.code).toBeGreaterThan(10);
      expect(githubUncheckedReason(failure, NOBODY).length, failure.code).toBeGreaterThan(10);
    }
  });

  it("names the reset of a spent limit as a time of day", () => {
    const failure = EVERY_FAILURE[0] as GitHubFailure;
    expect(githubFailureMessage(failure, NOBODY)).toMatch(/resets at .*\d{1,2}:\d{2}/u);
    expect(githubUncheckedReason(failure, NOBODY)).toMatch(/until .*\d{1,2}:\d{2}/u);
  });

  it("reads notFound as private, renamed or deleted — never asserts which", () => {
    for (const text of [
      githubFailureMessage({ code: "notFound" }, NOBODY),
      githubUncheckedReason({ code: "notFound" }, NOBODY),
    ]) {
      expect(text).toContain("private, renamed or deleted");
      expect(text).not.toMatch(/does not exist|a private repository/u);
    }
  });

  it("says whose limit is spent", () => {
    expect(githubFailureMessage(EVERY_FAILURE[0] as GitHubFailure, NOBODY)).toContain(
      "without a sign-in",
    );
  });
});

describe("inboxFailureMessage", () => {
  it("names the login when GitHub does not know it, and falls back otherwise", () => {
    expect(inboxFailureMessage({ code: "unprocessable" }, "octo-cat", NOBODY, false)).toContain(
      "octo-cat",
    );
    expect(inboxFailureMessage({ code: "network" }, "octo-cat", NOBODY, false)).toBe(
      githubFailureMessage({ code: "network" }, NOBODY),
    );
  });

  it("names nobody when the inbox was asked as the reader through gh", () => {
    expect(inboxFailureMessage({ code: "unprocessable" }, "@me", GH, false)).toBe(
      githubFailureMessage({ code: "unprocessable" }, GH),
    );
  });

  it("says how to name someone when there was nobody to ask about", () => {
    expect(inboxFailureMessage({ code: "noLogin" }, "@me", NOBODY, false)).toBe(
      "Connect gh, or add your GitHub username, in Settings ▸ GitHub to list the pull requests that request your review.",
    );
  });

  it("offers only the username on a run main does not use gh on", () => {
    expect(inboxFailureMessage({ code: "noLogin" }, "@me", NOBODY, true)).toBe(
      "Add your GitHub username in Settings ▸ GitHub to list the public pull requests that request your review.",
    );
  });
});

describe("queueFailureMessage", () => {
  it("says gh was not signed in when main found nobody to ask as, with the way to check again", () => {
    expect(queueFailureMessage({ code: "noToken" }, GH)).toBe(
      "Reviewer could not ask GitHub as you, because gh is not signed in. Check again in Settings ▸ GitHub.",
    );
  });

  it("says every other failure as the general sentence for gh", () => {
    for (const failure of EVERY_FAILURE) {
      expect(queueFailureMessage(failure, GH)).toBe(githubFailureMessage(failure, GH));
    }
  });
});

describe("settingsLinkParts", () => {
  it("splits a sentence around the place a link opens, and leaves one that names none", () => {
    expect(settingsLinkParts(githubPostFailureMessage({ code: "noToken" }, TOKEN))).toEqual({
      before:
        "Reviewer can't post to this pull request as you. Connect gh, or add a token for its owner, in ",
      after: ".",
    });
    expect(settingsLinkParts("GitHub did not answer in time.")).toBeNull();
  });
});

describe("the unexpected failure", () => {
  it("tells the reader what to do, not where a log is", () => {
    const text = githubFailureMessage({ code: "unexpected" }, NOBODY);
    expect(text).toContain("Try again");
    expect(text).not.toMatch(/log/iu);
  });
});

describe("githubPostFailureMessage", () => {
  const POST_ONLY: GitHubPostFailure[] = [
    { code: "noToken" },
    { code: "tokenExpired" },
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

  it("says something for every code, the base ones included", () => {
    for (const failure of [...EVERY_FAILURE, ...POST_ONLY]) {
      expect(githubPostFailureMessage(failure, TOKEN).length, failure.code).toBeGreaterThan(10);
    }
  });

  it("tells a reader whose answer never arrived that posting again cannot duplicate", () => {
    for (const code of ["timeout", "network"] as const) {
      expect(githubPostFailureMessage({ code }, TOKEN)).toMatch(/will not post it twice/u);
    }
  });

  it("says a token's spent limit is the token's", () => {
    expect(
      githubPostFailureMessage(
        {
          code: "rateLimited",
          resetAt: Date.UTC(2026, 9, 3),
          scope: "token",
        },
        TOKEN,
      ),
    ).toMatch(/your token/u);
  });
});

describe("tokenRefusalMessage", () => {
  it("names the scopes a classic token has, and points gh's kind at a fine-grained token", () => {
    expect(tokenRefusalMessage({ code: "classicScopes", scopes: ["repo", "gist"] })).toContain(
      "repo, gist",
    );
    expect(tokenRefusalMessage({ code: "classicScopes", scopes: [] })).toMatch(/no scopes/u);
    expect(tokenRefusalMessage({ code: "unsupportedKind", kind: "oauth" })).toMatch(
      /gh CLI.*fine-grained/u,
    );
    for (const kind of ["appUser", "installation", "refresh", "unknown"] as const) {
      expect(tokenRefusalMessage({ code: "unsupportedKind", kind }).length).toBeGreaterThan(10);
    }
    for (const failure of [
      { code: "malformed" } as const,
      { code: "classicScopesUnknown" } as const,
      ...EVERY_FAILURE,
    ]) {
      expect(tokenRefusalMessage(failure).length, failure.code).toBeGreaterThan(10);
    }
  });
});

describe("a failure said for whoever asked", () => {
  const RATE: GitHubFailure = {
    code: "rateLimited",
    resetAt: Date.UTC(2026, 9, 3),
    scope: "token",
  };

  it("says gh's sign-in was not accepted, and gh auth login, for a 401 through gh", () => {
    expect(githubPostFailureMessage({ code: "unauthorized" }, GH)).toBe(
      "gh's sign-in stopped working. Run gh auth login in Terminal, then Check again in Settings ▸ GitHub.",
    );
    expect(githubFailureMessage({ code: "unauthorized" }, GH)).toBe(
      "GitHub did not accept gh's sign-in. Run gh auth login in Terminal, then Check again in Settings ▸ GitHub.",
    );
    expect(githubUncheckedReason({ code: "unauthorized" }, GH)).toBe(
      "GitHub did not accept gh's sign-in; gh auth login in Terminal signs it in again",
    );
  });

  it("says gh auth refresh for a 403 through gh, and that SSO may be why without saying it is", () => {
    expect(githubPostFailureMessage({ code: "forbidden" }, GH)).toBe(
      "GitHub refused the request made through gh. Run gh auth refresh in Terminal, then post again. If an organization owns the repository, it may require gh's sign-in to be authorized for its single sign-on.",
    );
    expect(githubFailureMessage({ code: "forbidden" }, GH)).toBe(
      "GitHub refused the request made through gh. Run gh auth refresh in Terminal. If an organization owns the repository, it may require gh's sign-in to be authorized for its single sign-on.",
    );
    expect(githubUncheckedReason({ code: "forbidden" }, GH)).toBe(
      "GitHub refused the request made through gh; gh auth refresh in Terminal renews its sign-in, and an organization may require it authorized for single sign-on",
    );
  });

  it("names gh's account, not a token, for what GitHub did not show through gh", () => {
    expect(githubPostFailureMessage({ code: "notFound" }, GH)).toBe(
      "GitHub has nothing there that sam can see. gh's sign-in may not reach this repository, or the pull request was moved or deleted.",
    );
  });

  it("says the limit spent through gh is gh's, and a token's is the token's", () => {
    expect(githubFailureMessage(RATE, GH)).toContain("GitHub's limit for requests made through gh");
    expect(githubFailureMessage(RATE, TOKEN)).toContain("GitHub's limit for your token");
  });

  it("names no token in any sentence for a call made through gh", () => {
    for (const failure of [...EVERY_FAILURE, RATE]) {
      expect(githubFailureMessage(failure, GH), failure.code).not.toMatch(/token/u);
      expect(githubUncheckedReason(failure, GH), failure.code).not.toMatch(/token/u);
      expect(githubPostFailureMessage(failure, GH), failure.code).not.toMatch(/token/u);
      expect(inboxFailureMessage(failure, "@me", GH, false), failure.code).not.toMatch(/token/u);
    }
  });

  it("keeps the token's words for a call made with a pasted token", () => {
    expect(githubPostFailureMessage({ code: "unauthorized" }, TOKEN)).toBe(
      "GitHub did not accept your token. It may have been revoked or expired. Paste a new one in Settings ▸ GitHub.",
    );
    expect(githubPostFailureMessage({ code: "forbidden" }, TOKEN)).toContain(
      "Your token may not cover this repository",
    );
    expect(githubPostFailureMessage({ code: "notFound" }, TOKEN)).toContain(
      "nothing there that your token can see",
    );
    expect(githubFailureMessage({ code: "unauthorized" }, TOKEN)).toBe(
      "GitHub refused the request as unauthorized.",
    );
    expect(githubUncheckedReason({ code: "forbidden" }, TOKEN)).toBe("GitHub refused the request");
  });
});

describe("the line for a post that stopped", () => {
  const SIGN_IN_LOST: GitHubPostFailure = { code: "unauthorized" };
  const WAY_OUT = "Run gh auth login in Terminal, then Check again in Settings ▸ GitHub.";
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
    expect(postStoppedMessage({ code: "network" }, tally(2, 2, 2), TOKEN)).toBe(
      `2 of 6 comments are on GitHub. 2 are not, and 2 were never tried. ${githubPostFailureMessage({ code: "network" }, TOKEN)}`,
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
    expect(postStoppedMessage(SIGN_IN_LOST, tally(0, 3, 0), TOKEN)).toBe(
      githubPostFailureMessage(SIGN_IN_LOST, TOKEN),
    );
    expect(postStoppedMessage({ code: "network" }, tally(0, 1, 0), GH)).toBe(
      githubPostFailureMessage({ code: "network" }, GH),
    );
  });
});
