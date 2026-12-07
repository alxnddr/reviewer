import { describe, expect, it } from "vitest";
import { githubPullRequestOf } from "../../../shared/pull-request";
import { pullRequestActivity, pullRequestInfo } from "../stores/__fixtures__/github";
import type { PullRequestFacts } from "../stores/pull-request-facts";
import { FOCUS_REFRESH_MS, shouldRefreshOnFocus } from "./focus-refresh";

const AT = 1_700_000_000_000;
const PR = githubPullRequestOf({ owner: "acme", repo: "widget" }, 482);
const LOADED: PullRequestFacts = {
  pr: PR,
  info: { phase: "loaded", value: pullRequestInfo(), fetchedAt: AT },
  activity: { phase: "idle" },
};
const GH = { kind: "gh", login: "sam" } as const;

/** `LOADED` with its activity loaded at `fetchedAt`. */
function withActivity(fetchedAt: number): PullRequestFacts {
  return { ...LOADED, activity: { phase: "loaded", value: pullRequestActivity(), fetchedAt } };
}

describe("shouldRefreshOnFocus", () => {
  it("asks again for a signed-in reader once the answer is old enough, by gh or by token", () => {
    expect(shouldRefreshOnFocus(LOADED, GH, AT + FOCUS_REFRESH_MS)).toBe(true);
    expect(shouldRefreshOnFocus(LOADED, { kind: "token" }, AT + FOCUS_REFRESH_MS + 1)).toBe(true);
  });

  it("does not ask again before the interval is up", () => {
    expect(shouldRefreshOnFocus(LOADED, GH, AT + FOCUS_REFRESH_MS - 1)).toBe(false);
    expect(shouldRefreshOnFocus(withActivity(AT), GH, AT + FOCUS_REFRESH_MS - 1)).toBe(false);
  });

  it("never asks for an anonymous reader, however old the answer", () => {
    expect(shouldRefreshOnFocus(LOADED, { kind: "anonymous" }, AT + 10 * FOCUS_REFRESH_MS)).toBe(
      false,
    );
  });

  it("asks nothing about an answer that is not loaded", () => {
    const later = AT + 10 * FOCUS_REFRESH_MS;
    expect(shouldRefreshOnFocus(null, GH, later)).toBe(false);
    expect(shouldRefreshOnFocus({ ...LOADED, info: { phase: "loading" } }, GH, later)).toBe(false);
    expect(
      shouldRefreshOnFocus(
        { ...LOADED, info: { phase: "failed", failure: { code: "notFound" } } },
        GH,
        later,
      ),
    ).toBe(false);
  });

  it("asks nothing for the activity alone while the pull request's own answer is not loaded", () => {
    const facts: PullRequestFacts = { ...withActivity(AT), info: { phase: "loading" } };
    expect(shouldRefreshOnFocus(facts, GH, AT + 10 * FOCUS_REFRESH_MS)).toBe(false);
  });

  it("asks again once the activity is old enough, though the pull request's answer is newer", () => {
    const facts: PullRequestFacts = {
      ...withActivity(AT),
      info: { phase: "loaded", value: pullRequestInfo(), fetchedAt: AT + 4 * 60 * 1000 },
    };
    expect(shouldRefreshOnFocus(facts, GH, AT + FOCUS_REFRESH_MS)).toBe(true);
    expect(shouldRefreshOnFocus(facts, GH, AT + FOCUS_REFRESH_MS - 1)).toBe(false);
  });

  it("does not ask again on a return within two minutes, past main's one-minute memo", () => {
    const twoMinutes = 2 * 60 * 1000;
    expect(shouldRefreshOnFocus(LOADED, GH, AT + twoMinutes)).toBe(false);
    expect(shouldRefreshOnFocus(withActivity(AT), GH, AT + twoMinutes)).toBe(false);
  });
});
