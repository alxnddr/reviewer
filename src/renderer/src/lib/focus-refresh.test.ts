import { describe, expect, it } from "vitest";
import type { GitHubPullRequestInfo } from "../../../shared/github-ipc";
import { pullRequestInfo } from "../stores/__fixtures__/github";
import type { Loadable } from "../stores/pull-request-facts";
import { FOCUS_REFRESH_MS, shouldRefreshOnFocus } from "./focus-refresh";

const AT = 1_700_000_000_000;
const LOADED: Loadable<GitHubPullRequestInfo> = {
  phase: "loaded",
  value: pullRequestInfo(),
  fetchedAt: AT,
};
const GH = { kind: "gh", login: "sam" } as const;

describe("shouldRefreshOnFocus", () => {
  it("asks again for a signed-in reader once the answer is old enough, by gh or by token", () => {
    expect(shouldRefreshOnFocus(LOADED, GH, AT + FOCUS_REFRESH_MS)).toBe(true);
    expect(shouldRefreshOnFocus(LOADED, { kind: "token" }, AT + FOCUS_REFRESH_MS + 1)).toBe(true);
  });

  it("does not ask again before the interval is up", () => {
    expect(shouldRefreshOnFocus(LOADED, GH, AT + FOCUS_REFRESH_MS - 1)).toBe(false);
  });

  it("never asks for an anonymous reader, however old the answer", () => {
    expect(shouldRefreshOnFocus(LOADED, { kind: "anonymous" }, AT + 10 * FOCUS_REFRESH_MS)).toBe(
      false,
    );
  });

  it("asks nothing about an answer that is not loaded", () => {
    const later = AT + 10 * FOCUS_REFRESH_MS;
    expect(shouldRefreshOnFocus(null, GH, later)).toBe(false);
    expect(shouldRefreshOnFocus({ phase: "loading" }, GH, later)).toBe(false);
    expect(
      shouldRefreshOnFocus({ phase: "failed", failure: { code: "notFound" } }, GH, later),
    ).toBe(false);
  });

  it("waits at least two minutes, past main's one-minute memo", () => {
    expect(FOCUS_REFRESH_MS).toBeGreaterThanOrEqual(2 * 60 * 1000);
  });
});
