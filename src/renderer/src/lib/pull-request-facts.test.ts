import { describe, expect, it } from "vitest";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { pullRequestInfo } from "../stores/__fixtures__/github";
import { identityFacts } from "./pull-request-facts";

// The identity block's states: the artifact alone until GitHub answers, GitHub's facts once it
// does, who could not see a private pull request when it does not, and a quiet hint otherwise.

const PR = githubPullRequestOf({ owner: "acme", repo: "widget" }, 482);
const ANONYMOUS = { kind: "anonymous" } as const;

describe("identityFacts", () => {
  it("draws the artifact alone until GitHub has answered", () => {
    expect(identityFacts(null, ANONYMOUS, PR)).toEqual({ kind: "nothing" });
    expect(identityFacts({ phase: "idle" }, ANONYMOUS, PR)).toEqual({ kind: "nothing" });
    expect(identityFacts({ phase: "loading" }, ANONYMOUS, PR)).toEqual({ kind: "nothing" });
  });

  it("draws GitHub's answer once it has one", () => {
    const info = pullRequestInfo();
    expect(identityFacts({ phase: "loaded", value: info, fetchedAt: 0 }, ANONYMOUS, PR)).toEqual({
      kind: "loaded",
      info,
    });
  });

  it("says who GitHub hid a pull request from, and what would let them see it", () => {
    const hidden = { phase: "failed", failure: { code: "notFound" } } as const;
    expect(identityFacts(hidden, ANONYMOUS, PR)).toEqual({
      kind: "hidden",
      sentence:
        "GitHub didn't show this pull request to Reviewer. Sign in with gh or add a token in Settings ▸ GitHub to see private ones.",
    });
    expect(identityFacts(hidden, { kind: "gh", login: "sam" }, PR)).toEqual({
      kind: "hidden",
      sentence:
        "GitHub didn't show this pull request to sam. gh may not have access to acme's private repositories.",
    });
    expect(identityFacts(hidden, { kind: "token" }, PR)).toEqual({
      kind: "hidden",
      sentence:
        "GitHub didn't show this pull request to your token, which may not cover this repository. See Settings ▸ GitHub.",
    });
  });

  it("draws nothing under the name for any other failure, and says why in the link's hint", () => {
    expect(identityFacts({ phase: "failed", failure: { code: "network" } }, ANONYMOUS, PR)).toEqual(
      {
        kind: "unchecked",
        hint: "Not checked with GitHub just now: GitHub could not be reached.",
      },
    );
  });

  it("says gh's sign-in was refused, with gh's command, when gh asked", () => {
    expect(
      identityFacts(
        { phase: "failed", failure: { code: "forbidden" } },
        { kind: "gh", login: "sam" },
        PR,
      ),
    ).toEqual({
      kind: "unchecked",
      hint: "Not checked with GitHub just now: GitHub refused the request made through gh; gh auth refresh in Terminal renews its sign-in, and an organization may require it authorized for single sign-on.",
    });
  });
});
