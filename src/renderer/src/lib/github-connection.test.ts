import { describe, expect, it } from "vitest";
import {
  GH_MIN_VERSION,
  ghVersionLabel,
  type GitHubStatus,
  type GitHubTokenStatus,
} from "../../../shared/github-posting";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { githubStatus } from "../stores/__fixtures__/github";
import {
  blockedSaysMore,
  connectionLine,
  inboxReader,
  inboxWho,
  postingBlocked,
  postingBlockedSentence,
  readerFor,
} from "./github-connection";

// Settings ▸ GitHub's status line for every state main reports, and the smaller questions other
// surfaces ask of the same status.

const ACME: GitHubTokenStatus = {
  kind: "fineGrained",
  login: "sam",
  owner: "acme",
  expiresAt: null,
};
const NORTHWIND: GitHubTokenStatus = { ...ACME, owner: "northwind" };
const CLASSIC: GitHubTokenStatus = { kind: "classic", login: "sam", owner: null, expiresAt: null };
const READY: GitHubStatus["gh"] = { kind: "ready", login: "sam" };
const PR = githubPullRequestOf({ owner: "Acme", repo: "widget" }, 482);

describe("connectionLine", () => {
  it("says gh is connected, and which owners a pasted token still answers for", () => {
    expect(connectionLine(githubStatus({ gh: READY }))).toEqual({
      sentence: "Connected through gh as sam.",
      actions: [{ kind: "checkAgain" }],
    });
    expect(connectionLine(githubStatus({ gh: READY, tokens: [ACME, CLASSIC] })).sentence).toBe(
      "Connected through gh as sam. Your token is used for acme.",
    );
    expect(connectionLine(githubStatus({ gh: READY, tokens: [ACME, NORTHWIND] })).sentence).toBe(
      "Connected through gh as sam. Your tokens are used for acme and northwind.",
    );
  });

  it("gives a signed-out gh the command that signs it in, by why it is signed out", () => {
    const signedOut = (why: "none" | "error" | "timeout" | "refreshExpired") =>
      connectionLine(githubStatus({ gh: { kind: "signedOut", why } }));
    expect(signedOut("none")).toEqual({
      sentence:
        "gh is installed but not signed in to github.com. Run gh auth login in Terminal, then check again.",
      actions: [{ kind: "copyCommand", command: "gh auth login" }, { kind: "checkAgain" }],
    });
    const stopped = {
      sentence:
        "gh's sign-in to github.com has stopped working. Run gh auth login in Terminal, then check again.",
      actions: [{ kind: "copyCommand", command: "gh auth login" }, { kind: "checkAgain" }],
    };
    expect(signedOut("error")).toEqual(stopped);
    expect(signedOut("refreshExpired")).toEqual(stopped);
    // No answer in time: asking again first, and the command that shows what gh says for itself
    // for when it keeps happening.
    expect(signedOut("timeout")).toEqual({
      sentence:
        "gh didn't answer in time when Reviewer asked whether it is signed in. If it keeps happening, run gh auth status in Terminal.",
      actions: [{ kind: "checkAgain" }, { kind: "copyCommand", command: "gh auth status" }],
    });
  });

  it("asks for a newer gh, naming the version main holds it to", () => {
    expect(ghVersionLabel(GH_MIN_VERSION)).toBe("2.81.0");
    expect(connectionLine(githubStatus({ gh: { kind: "tooOld" } }))).toEqual({
      sentence:
        "This gh is too old for Reviewer, which needs 2.81.0 or newer. Update it, for example with brew upgrade gh, then check again.",
      actions: [{ kind: "copyCommand", command: "brew upgrade gh" }, { kind: "checkAgain" }],
    });
  });

  it("offers gh back when it was turned off, and says what reads in the meantime", () => {
    expect(connectionLine(githubStatus({ gh: { kind: "off" } }))).toEqual({
      sentence: "Not using gh. Reading public pull requests without a sign-in.",
      actions: [{ kind: "useGh" }],
    });
    expect(connectionLine(githubStatus({ gh: { kind: "off" }, tokens: [ACME] })).sentence).toBe(
      "Not using gh. Signed in with a token as sam, for acme.",
    );
  });

  it("points at gh when it is missing, and at the token when one is held, with Check again", () => {
    expect(connectionLine(githubStatus())).toEqual({
      sentence:
        "Reading public pull requests without a sign-in. To see private ones and post drafts, install GitHub's gh and sign in, or add a token.",
      actions: [{ kind: "aboutGh" }, { kind: "checkAgain" }],
    });
    expect(connectionLine(githubStatus({ tokens: [ACME] }))).toEqual({
      sentence: "Signed in with a token as sam, for acme.",
      actions: [{ kind: "forgetToken", owner: "acme" }, { kind: "checkAgain" }],
    });
    expect(connectionLine(githubStatus({ tokens: [CLASSIC] })).sentence).toBe(
      "Signed in with a token as sam, for public repositories.",
    );
    expect(connectionLine(githubStatus({ tokens: [ACME, NORTHWIND, CLASSIC] }))).toEqual({
      sentence: "Signed in with tokens for acme, northwind and public repositories.",
      actions: [{ kind: "checkAgain" }],
    });
  });

  const OFF =
    "gh, tokens and posting are off. Quit Reviewer and open it again from the Dock or Finder.";

  it("says gh and posting are off on an exposed run, naming the switch, and offers nothing", () => {
    expect(
      connectionLine(githubStatus({ gh: READY, tokens: [ACME], exposedBy: ["inspect"] })),
    ).toEqual({
      sentence: `Reviewer was started with --inspect, which other programs can use to run code inside Reviewer. ${OFF}`,
      actions: [],
    });
  });

  // One case per kind of switch main checks (`shared/github-posting.ts`'s `exposureKind`): what
  // each hands another program, so a proxy is never said to expose the window.
  it.each([
    [
      "remote-debugging-port",
      "Reviewer was started with --remote-debugging-port, which other programs can use to drive this window.",
    ],
    [
      "inspect-brk",
      "Reviewer was started with --inspect-brk, which other programs can use to run code inside Reviewer.",
    ],
    [
      "log-net-log",
      "Reviewer was started with --log-net-log, which can write Reviewer's network requests to a log.",
    ],
    [
      "enable-tracing",
      "Reviewer was started with --enable-tracing, which can record Reviewer's internals to a file.",
    ],
    [
      "SSLKEYLOGFILE",
      "Reviewer was started with SSLKEYLOGFILE, which can write the keys to Reviewer's encrypted connections to a file.",
    ],
    [
      "ignore-certificate-errors",
      "Reviewer was started with --ignore-certificate-errors, which can make Reviewer trust a server that is not GitHub.",
    ],
    [
      "proxy-server",
      "Reviewer was started with --proxy-server, which can send Reviewer's network traffic somewhere else.",
    ],
  ] as const)("says what %s exposes", (name, said) => {
    expect(connectionLine(githubStatus({ exposedBy: [name] })).sentence).toBe(`${said} ${OFF}`);
  });

  it("says each kind once, naming its switches together, in the order main named them", () => {
    expect(
      connectionLine(
        githubStatus({
          exposedBy: [
            "remote-debugging-port",
            "host-rules",
            "remote-allow-origins",
            "SSLKEYLOGFILE",
          ],
        }),
      ).sentence,
    ).toBe(
      `Reviewer was started with --remote-debugging-port and --remote-allow-origins, which other programs can use to drive this window. It was also started with --host-rules, which can send Reviewer's network traffic somewhere else. It was also started with SSLKEYLOGFILE, which can write the keys to Reviewer's encrypted connections to a file. ${OFF}`,
    );
  });

  it("never shows a token prefix or a path, and a version only to a gh that is too old", () => {
    const states: GitHubStatus["gh"][] = [
      READY,
      { kind: "off" },
      { kind: "missing" },
      { kind: "tooOld" },
      { kind: "signedOut", why: "none" },
      { kind: "signedOut", why: "error" },
      { kind: "signedOut", why: "timeout" },
      { kind: "signedOut", why: "refreshExpired" },
    ];
    for (const gh of states) {
      for (const tokens of [[], [ACME], [CLASSIC]]) {
        const { sentence } = connectionLine(githubStatus({ gh, tokens }));
        expect(sentence).not.toMatch(/github_pat_|ghp_|gho_|\//u);
        if (gh.kind !== "tooOld") {
          expect(sentence).not.toMatch(/\d+\.\d+/u);
        }
      }
    }
  });
});

describe("readerFor", () => {
  it("follows main's order: the owner's token, then gh, then a classic token, then nobody", () => {
    expect(readerFor(null, "acme")).toEqual({ kind: "anonymous" });
    expect(readerFor(githubStatus(), "acme")).toEqual({ kind: "anonymous" });
    expect(readerFor(githubStatus({ gh: READY, tokens: [ACME] }), "ACME")).toEqual({
      kind: "token",
    });
    expect(readerFor(githubStatus({ gh: READY, tokens: [CLASSIC] }), "acme")).toEqual({
      kind: "gh",
      login: "sam",
    });
    expect(readerFor(githubStatus({ tokens: [CLASSIC] }), "acme")).toEqual({ kind: "token" });
  });
});

describe("inboxReader", () => {
  it("is gh while it is signed in, and nobody otherwise, whatever tokens are held", () => {
    expect(inboxReader(githubStatus({ gh: READY, tokens: [ACME] }))).toEqual({
      kind: "gh",
      login: "sam",
    });
    expect(inboxReader(githubStatus({ tokens: [ACME, CLASSIC] }))).toEqual({ kind: "anonymous" });
    expect(inboxReader(null)).toEqual({ kind: "anonymous" });
  });
});

describe("inboxWho", () => {
  it("is the reader through gh, else the typed username, else nobody", () => {
    expect(inboxWho(githubStatus({ gh: READY }), "octocat")).toEqual({ kind: "ask", who: "@me" });
    expect(inboxWho(githubStatus(), "octocat")).toEqual({ kind: "ask", who: "octocat" });
    expect(inboxWho(null, "octocat")).toEqual({ kind: "ask", who: "octocat" });
    expect(inboxWho(githubStatus(), null)).toEqual({ kind: "nobody" });
  });

  it("is not known yet while main is still finding gh and no username is typed", () => {
    expect(inboxWho(null, null)).toEqual({ kind: "detecting" });
  });
});

describe("postingBlocked", () => {
  it("names what stands between postable comments and Post, and nothing while Post is offered", () => {
    expect(postingBlocked(githubStatus(), PR, true)).toBe("connect");
    expect(postingBlocked(githubStatus({ gh: READY }), PR, true)).toBeNull();
    expect(postingBlocked(githubStatus({ tokens: [ACME] }), PR, true)).toBeNull();
    expect(postingBlocked(githubStatus({ gh: READY, exposedBy: ["inspect"] }), PR, true)).toBe(
      "exposed",
    );
  });

  it("says nothing before main has answered, for a review of no pull request, or with nothing to post", () => {
    expect(postingBlocked(null, PR, true)).toBeNull();
    expect(postingBlocked(githubStatus(), null, true)).toBeNull();
    expect(postingBlocked(githubStatus(), PR, false)).toBeNull();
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
    // gh's sign-in refused, a token gone or expired: the failure's sentence already sends the
    // reader to Settings ▸ GitHub, so the foot says one sentence, not two.
    expect(blockedSaysMore("connect", { code: "unauthorized" })).toBe(false);
    expect(blockedSaysMore("connect", { code: "tokenExpired" })).toBe(false);
    expect(blockedSaysMore("connect", { code: "noToken" })).toBe(false);
    expect(blockedSaysMore("exposed", { code: "unauthorized" })).toBe(true);
    expect(blockedSaysMore("exposed", { code: "debuggingEnabled" })).toBe(false);
  });
});
