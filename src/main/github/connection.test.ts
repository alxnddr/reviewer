import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExposingSwitch } from "../../shared/github-posting";
import { connectionChanged, createGitHubConnection, TELL_COALESCE_MS } from "./connection";
import type { Gh, GhState } from "./gh/gh";

// Who a call is made as, against a gh whose state the test sets. The spawn path behind `Gh` has
// its own suite (`gh/gh.test.ts`).

const READY: GhState = {
  kind: "ready",
  login: "octocat",
  version: { major: 2, minor: 106, patch: 1 },
};

function fakeGh(initial: GhState) {
  let current = initial;
  const stale = new Set<() => void>();
  const gh = {
    state: vi.fn(() => Promise.resolve(current)),
    forget: vi.fn(),
    onStale: (listener: () => void) => {
      stale.add(listener);
      return () => stale.delete(listener);
    },
  } satisfies Pick<Gh, "state" | "forget" | "onStale">;
  /** What `gh/transport.ts` does after a 401: the state goes stale, and gh says so. */
  const goStale = (next: GhState): void => {
    current = next;
    for (const listener of stale) {
      listener();
    }
  };
  return { gh, set: (next: GhState) => (current = next), goStale };
}

function connectionWith(state: GhState, exposedBy: readonly ExposingSwitch[] = []) {
  const { gh, set, goStale } = fakeGh(state);
  const changed = vi.fn();
  const connection = createGitHubConnection({ gh, exposedBy: () => exposedBy, changed });
  return { connection, gh, set, goStale, changed };
}

describe("who a call is made as", () => {
  it("is the reader's gh when it is signed in, and nobody otherwise", async () => {
    const { connection, set } = connectionWith(READY);
    expect(await connection.authFor()).toEqual({ kind: "gh", login: "octocat" });
    expect(await connection.queueAsk()).toEqual({
      kind: "me",
      auth: { kind: "gh", login: "octocat" },
      login: "octocat",
    });
    set({ kind: "signedOut" });
    expect(await connection.authFor()).toBeNull();
    expect(await connection.queueAsk()).toEqual({ kind: "nobody" });
  });

  it("never asks gh on an exposed run, and says so", async () => {
    const { connection, gh } = connectionWith(READY, ["remote-debugging-port"]);
    expect(await connection.authFor()).toBeNull();
    expect(await connection.queueAsk()).toEqual({ kind: "nobody" });
    expect(await connection.status()).toEqual({
      kind: "exposed",
      by: ["remote-debugging-port"],
    });
    expect(gh.state).not.toHaveBeenCalled();
  });
});

describe("status", () => {
  it("detects gh again on each ask while it is not connected, and keeps a connected one", async () => {
    const { connection, gh, set } = connectionWith({ kind: "missing" });
    expect(await connection.status()).toEqual({ kind: "notInstalled" });
    set({ kind: "tooOld" });
    expect(await connection.status()).toEqual({ kind: "tooOld" });
    set({ kind: "signedOut" });
    expect(await connection.status()).toEqual({ kind: "signedOut" });
    set(READY);
    expect(await connection.status()).toEqual({ kind: "connected", login: "octocat" });
    expect(gh.forget).toHaveBeenCalledTimes(4);
    await connection.status();
    expect(gh.forget).toHaveBeenCalledTimes(4);
  });

  it("starts no second detection while one is out", async () => {
    const { connection, gh } = connectionWith({ kind: "signedOut" });
    const answers = await Promise.all([connection.status(), connection.status()]);
    expect(answers).toEqual([{ kind: "signedOut" }, { kind: "signedOut" }]);
    expect(gh.forget).toHaveBeenCalledTimes(1);
    expect(gh.state).toHaveBeenCalledTimes(1);
  });
});

describe("connectionChanged", () => {
  it("is true for another state or login, and false for the same login in another case", () => {
    const connected = { kind: "connected", login: "octocat" } as const;
    expect(connectionChanged(connected, { kind: "connected", login: "OctoCat" })).toBe(false);
    expect(connectionChanged(connected, { kind: "connected", login: "hubot" })).toBe(true);
    expect(connectionChanged(connected, { kind: "signedOut" })).toBe(true);
    expect(connectionChanged({ kind: "tooOld" }, { kind: "notInstalled" })).toBe(true);
  });
});

describe("telling the window", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("tells it once when gh goes stale and reads signed out, and the window's re-ask tells it nothing", async () => {
    vi.useFakeTimers();
    const { connection, goStale, changed } = connectionWith(READY);
    await connection.status();
    goStale({ kind: "signedOut" });
    goStale({ kind: "signedOut" });
    await vi.advanceTimersByTimeAsync(TELL_COALESCE_MS);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await connection.status()).toEqual({ kind: "signedOut" });
    goStale({ kind: "signedOut" });
    await vi.advanceTimersByTimeAsync(TELL_COALESCE_MS);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("tells it nothing when the sign-in read again is the one it holds", async () => {
    vi.useFakeTimers();
    const { connection, goStale, changed } = connectionWith(READY);
    await connection.status();
    goStale({ ...READY, login: "OCTOCAT" });
    await vi.advanceTimersByTimeAsync(TELL_COALESCE_MS);
    expect(changed).not.toHaveBeenCalled();
  });

  it("tells it when a call reads gh in another state than the window was answered", async () => {
    vi.useFakeTimers();
    const { connection, set, changed } = connectionWith(READY);
    await connection.status();
    set({ ...READY, login: "hubot" });
    await connection.queueAsk();
    await connection.authFor();
    await vi.advanceTimersByTimeAsync(TELL_COALESCE_MS);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("tells nothing to a window that has not asked yet", async () => {
    vi.useFakeTimers();
    const { goStale, changed } = connectionWith(READY);
    goStale({ kind: "missing" });
    await vi.advanceTimersByTimeAsync(TELL_COALESCE_MS);
    expect(changed).not.toHaveBeenCalled();
  });

  it("never asks gh on an exposed run when told it went stale, and tells nothing", async () => {
    vi.useFakeTimers();
    const { connection, gh, goStale, changed } = connectionWith(READY, ["remote-debugging-port"]);
    await connection.status();
    goStale({ kind: "signedOut" });
    await vi.advanceTimersByTimeAsync(TELL_COALESCE_MS);
    expect(gh.state).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });
});
