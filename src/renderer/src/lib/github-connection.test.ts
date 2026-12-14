import { describe, expect, it } from "vitest";
import { GH_MIN_VERSION, ghVersionLabel } from "../../../shared/github-posting";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { connectedAs, NOT_INSTALLED } from "../stores/__fixtures__/github";
import { GH_INSTALL, GH_SIGN_IN, GH_UPGRADE } from "./gh-commands";
import { postStoppedMessage } from "./github-failure-message";
import {
  accountView,
  blockedSaysMore,
  postingBlocked,
  postingBlockedSentence,
  readerFor,
} from "./github-connection";

// Settings ▸ GitHub's Account for every state main reports, and the smaller questions other
// surfaces ask of the same status.

const PR = githubPullRequestOf({ owner: "acme", repo: "widget" }, 7);

describe("accountView", () => {
  it("is the login once connected, and nothing yet before main answers", () => {
    expect(accountView(null)).toEqual({ kind: "detecting" });
    expect(accountView(connectedAs("sam"))).toEqual({ kind: "connected", login: "sam" });
  });

  it("draws the two steps while gh is not connected, the passed one ticked", () => {
    expect(accountView(NOT_INSTALLED)).toMatchObject({
      install: { label: "Install gh", done: false, command: GH_INSTALL },
      signIn: { done: false, command: GH_SIGN_IN },
      note: null,
    });
    expect(accountView({ kind: "signedOut" })).toMatchObject({
      install: { done: true, command: null },
      signIn: { done: false, command: GH_SIGN_IN },
    });
    expect(accountView({ kind: "tooOld" })).toMatchObject({
      install: { label: "Update gh", done: false, command: GH_UPGRADE },
      note: `This gh is too old: Reviewer needs ${ghVersionLabel(GH_MIN_VERSION)} or newer.`,
    });
  });

  it("asks for the same command a post refused for gh's sign-in names", () => {
    const refused = postStoppedMessage(
      { code: "unauthorized" },
      { onGitHub: 0, notPosted: 1, neverTried: 0 },
      { kind: "gh", login: "sam" },
    );
    expect(refused).toContain(GH_SIGN_IN);
  });

  it("says each kind of switch once on an exposed run, naming its switches together", () => {
    expect(
      accountView({
        kind: "exposed",
        by: ["remote-debugging-port", "host-rules", "remote-allow-origins", "SSLKEYLOGFILE"],
      }),
    ).toEqual({
      kind: "exposed",
      sentence:
        "Reviewer was started with --remote-debugging-port and --remote-allow-origins, which other programs can use to drive this window. It was also started with --host-rules, which can send Reviewer's network traffic somewhere else. It was also started with SSLKEYLOGFILE, which can write the keys to Reviewer's encrypted connections to a file. gh and posting are off. Quit Reviewer and open it again from the Dock or Finder.",
    });
  });
});

describe("readerFor", () => {
  it("is gh's login while it is connected, and nobody otherwise", () => {
    expect(readerFor(connectedAs("sam"))).toEqual({ kind: "gh", login: "sam" });
    expect(readerFor({ kind: "signedOut" })).toEqual({ kind: "nobody" });
    expect(readerFor(null)).toEqual({ kind: "nobody" });
  });
});

describe("postingBlocked", () => {
  it("names what stands between postable comments and Post, and nothing while Post is offered", () => {
    expect(postingBlocked(NOT_INSTALLED, PR, true)).toBe("connect");
    expect(postingBlocked({ kind: "signedOut" }, PR, true)).toBe("connect");
    expect(postingBlocked(connectedAs("sam"), PR, true)).toBeNull();
    expect(postingBlocked({ kind: "exposed", by: ["inspect"] }, PR, true)).toBe("exposed");
  });

  it("says nothing before main has answered, for a review of no pull request, or with nothing to post", () => {
    expect(postingBlocked(null, PR, true)).toBeNull();
    expect(postingBlocked(NOT_INSTALLED, null, true)).toBeNull();
    expect(postingBlocked(NOT_INSTALLED, PR, false)).toBeNull();
  });
});

describe("postingBlockedSentence", () => {
  it("names the place that changes it, so the line can link there", () => {
    expect(postingBlockedSentence("connect")).toBe(
      "To post these to the pull request, connect gh in Settings ▸ GitHub.",
    );
    expect(postingBlockedSentence("exposed")).toBe(
      "Posting is off for this run of Reviewer. Settings ▸ GitHub says why.",
    );
  });
});

describe("blockedSaysMore", () => {
  it("says why Post went under a failure that does not say it, and not twice under one about the credential", () => {
    expect(blockedSaysMore("connect", null)).toBe(true);
    expect(blockedSaysMore("connect", { code: "network" })).toBe(true);
    // gh's sign-in refused or gone: the failure's sentence already says what to do, so the foot
    // says one sentence, not two.
    expect(blockedSaysMore("connect", { code: "unauthorized" })).toBe(false);
    expect(blockedSaysMore("connect", { code: "noToken" })).toBe(false);
    expect(blockedSaysMore("exposed", { code: "unauthorized" })).toBe(true);
    expect(blockedSaysMore("exposed", { code: "debuggingEnabled" })).toBe(false);
  });
});
