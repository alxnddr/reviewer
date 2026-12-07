import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReviewOrigin } from "../../../shared/review";
import { resolveSettings } from "../../../shared/settings";
import { stubBridge } from "../stores/__fixtures__/bridge";
import { githubStatus } from "../stores/__fixtures__/github";
import { useGitHubStore } from "../stores/github";
import { createSessionSlice, useReviewStore } from "../stores/review";
import { NO_POSTING } from "./github-posting";
import { ghSettingChanged, recheckGitHubConnection } from "./github-recheck";

// When a settings change is worth having main find `gh` again, and what follows a re-ask that
// finds gh signed in anew.

describe("ghSettingChanged", () => {
  const before = resolveSettings({}, { systemDark: false });

  it("is true when whether gh is used changed, either way", () => {
    const off = resolveSettings({ useGh: false }, { systemDark: false });
    expect(ghSettingChanged(before, off)).toBe(true);
    expect(ghSettingChanged(off, before)).toBe(true);
  });

  it("is false for a change to anything else, or no change", () => {
    expect(
      ghSettingChanged(before, resolveSettings({ diffFontSize: 15 }, { systemDark: false })),
    ).toBe(false);
    expect(ghSettingChanged(before, before)).toBe(false);
  });
});

describe("Check again, after a post GitHub refused gh's sign-in for", () => {
  const SESSION = "11111111-1111-4111-8111-111111111111";
  const COMMENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const ORIGIN: ReviewOrigin = {
    repo: { path: "/repo", name: "repo" },
    base: "main",
    head: "a".repeat(40),
    patch: null,
    reviewedHead: "a".repeat(40),
    pr: { host: "github.com", owner: "acme", repo: "widget", number: 7 },
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("takes the refusal off the rail and the card once gh is signed in again", async () => {
    stubBridge({
      checkGitHubGh: vi
        .fn()
        .mockResolvedValue(githubStatus({ gh: { kind: "ready", login: "octocat" } })),
    });
    useGitHubStore.setState({ status: githubStatus({ gh: { kind: "signedOut", why: "error" } }) });
    useReviewStore.setState({
      activeSessionId: SESSION,
      sessions: {
        [SESSION]: createSessionSlice(
          { id: SESSION, repo: ORIGIN.repo },
          {
            needsDerive: false,
            reviewOrigin: ORIGIN,
            posting: {
              ...NO_POSTING,
              stopped: {
                failure: { code: "unauthorized" },
                asked: 1,
                posted: 0,
                failed: 1,
                unreached: 0,
              },
              askedAs: { kind: "gh", login: "octocat" },
              outcomes: { [COMMENT]: { kind: "failed", failure: { code: "unauthorized" } } },
            },
          },
        ),
      },
    });
    await recheckGitHubConnection();
    const posting = useReviewStore.getState().sessions[SESSION]?.posting;
    expect(posting?.stopped).toBeNull();
    expect(posting?.outcomes).toEqual({});
  });
});
