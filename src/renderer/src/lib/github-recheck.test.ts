import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitHubQueueResponse } from "../../../shared/github-ipc";
import type { ReviewOrigin } from "../../../shared/review";
import { resolveSettings } from "../../../shared/settings";
import { stubBridge } from "../stores/__fixtures__/bridge";
import { githubStatus } from "../stores/__fixtures__/github";
import { useGitHubStore } from "../stores/github";
import { createSessionSlice, useReviewStore } from "../stores/review";
import { queueFor, useReviewQueueStore, type QueueEntry } from "../stores/review-queue";
import { NO_POSTING } from "./github-posting";
import { ghSettingChanged, recheckGitHubConnection, rereadGitHubSignIn } from "./github-recheck";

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
              stopped: { failure: { code: "unauthorized" }, ids: [COMMENT] },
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

describe("the review queue across sign-ins", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useReviewQueueStore.setState({ entry: null });
  });

  const SAMS: QueueEntry = {
    login: "sam",
    queue: { phase: "loaded", value: { items: [], total: 0 }, fetchedAt: 0 },
    outcomes: {},
  };

  it("draws nothing of one login's queue once gh is found signed in as another", async () => {
    stubBridge({
      getGitHubStatus: vi
        .fn()
        .mockResolvedValue(githubStatus({ gh: { kind: "ready", login: "lee" } })),
    });
    useGitHubStore.setState({ status: githubStatus({ gh: { kind: "ready", login: "sam" } }) });
    useReviewQueueStore.setState({ entry: SAMS });
    await rereadGitHubSignIn(null);
    expect(queueFor(useReviewQueueStore.getState().entry, "lee")).toBeNull();
  });

  // The start screen asks for the login gh is signed in as the moment the new status lands (its
  // effect), and the sign-in follow-up runs once the ask of the status returns: which one runs
  // first is React's scheduling, so neither order may lose the new login's queue.
  const NEW_SIGN_IN = [
    ["Check again", () => recheckGitHubConnection()],
    ["a re-read on focus or main's word", () => rereadGitHubSignIn(null)],
  ] as const;

  for (const [path, follow] of NEW_SIGN_IN) {
    it(`draws the new login's queue when the start screen asked before the follow-up (${path})`, async () => {
      const status = githubStatus({ gh: { kind: "ready", login: "lee" } });
      let answer: (response: GitHubQueueResponse) => void = () => {};
      const asks = vi.fn(
        () =>
          new Promise<GitHubQueueResponse>((resolve) => {
            answer = resolve;
          }),
      );
      stubBridge({
        getGitHubStatus: vi.fn().mockResolvedValue(status),
        checkGitHubGh: vi.fn().mockResolvedValue(status),
        getGitHubReviewQueue: asks,
      });
      useGitHubStore.setState({ status: githubStatus({ gh: { kind: "ready", login: "sam" } }) });
      useReviewQueueStore.setState({ entry: SAMS });

      const asked = useReviewQueueStore.getState().load("lee");
      await follow();
      answer({ ok: true, value: { items: [], total: 0 } });
      await asked;

      expect(asks).toHaveBeenCalledTimes(1);
      expect(queueFor(useReviewQueueStore.getState().entry, "lee")?.phase).toBe("loaded");
    });

    it(`draws the new login's queue when the follow-up ran before the start screen asked (${path})`, async () => {
      const status = githubStatus({ gh: { kind: "ready", login: "lee" } });
      const asks = vi.fn().mockResolvedValue({ ok: true, value: { items: [], total: 0 } });
      stubBridge({
        getGitHubStatus: vi.fn().mockResolvedValue(status),
        checkGitHubGh: vi.fn().mockResolvedValue(status),
        getGitHubReviewQueue: asks,
      });
      useGitHubStore.setState({ status: githubStatus({ gh: { kind: "ready", login: "sam" } }) });
      useReviewQueueStore.setState({ entry: SAMS });

      await follow();
      // Nothing of sam's is drawn for lee in between.
      expect(queueFor(useReviewQueueStore.getState().entry, "lee")).toBeNull();
      await useReviewQueueStore.getState().load("lee");

      expect(asks).toHaveBeenCalledTimes(1);
      expect(queueFor(useReviewQueueStore.getState().entry, "lee")?.phase).toBe("loaded");
    });
  }

  it("keeps the queue when the re-read finds the same login", async () => {
    stubBridge({
      getGitHubStatus: vi
        .fn()
        .mockResolvedValue(githubStatus({ gh: { kind: "ready", login: "sam" } })),
    });
    useGitHubStore.setState({ status: githubStatus({ gh: { kind: "ready", login: "sam" } }) });
    useReviewQueueStore.setState({ entry: SAMS });
    await rereadGitHubSignIn(null);
    expect(useReviewQueueStore.getState().entry).toEqual(SAMS);
  });
});
