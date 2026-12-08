import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExposingSwitch, GitHubStatus } from "../../shared/github-posting";
import { connectionChanged, createGitHubConnection, TELL_COALESCE_MS } from "./connection";
import { createCredentialVault } from "./credentials";
import type { Gh, GhState } from "./gh/gh";

// Who a call is made as, against a gh whose state the test sets. The spawn path behind `Gh` has
// its own suite (`gh/gh.test.ts`); here only the order and the memo are in question.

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
    recheck: vi.fn(() => Promise.resolve(current)),
    forget: vi.fn(),
    onStale: (listener: () => void) => {
      stale.add(listener);
      return () => stale.delete(listener);
    },
  } satisfies Pick<Gh, "state" | "recheck" | "forget" | "onStale">;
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
  const vault = createCredentialVault();
  const { gh, set, goStale } = fakeGh(state);
  const live = { useGh: true, chosenGh: null as string | null };
  const changed = vi.fn();
  const connection = createGitHubConnection({
    vault,
    gh,
    useGh: () => live.useGh,
    chosenGh: () => live.chosenGh,
    exposedBy: () => exposedBy,
    changed,
  });
  return { connection, vault, gh, set, goStale, live, changed };
}

const token = (owner: string | null) =>
  ({
    kind: owner === null ? "classic" : "fineGrained",
    login: "octocat",
    owner,
    expiresAt: null,
    token: `github_pat_${owner ?? "classic"}`,
  }) as const;

describe("authFor", () => {
  it("takes the owner's token, then gh, then the classic token, then none", async () => {
    const { connection, vault } = connectionWith(READY);
    vault.add(token(null));
    vault.add(token("acme"));
    expect(await connection.authFor("ACME")).toMatchObject({ kind: "token", scope: "acme" });
    expect(await connection.authFor("octocat")).toEqual({ kind: "gh", login: "octocat" });

    const signedOut = connectionWith({ kind: "signedOut", why: "none" });
    expect(await signedOut.connection.authFor("octocat")).toBeNull();
    signedOut.vault.add(token(null));
    expect(await signedOut.connection.authFor("octocat")).toMatchObject({
      kind: "token",
      scope: "*",
    });
  });

  it("drops gh's kept state when the setting that decides it changes", async () => {
    const { connection, gh, live } = connectionWith(READY);
    await connection.authFor("octocat");
    await connection.authFor("octocat");
    expect(gh.forget).not.toHaveBeenCalled();
    live.useGh = false;
    await connection.authFor("octocat");
    expect(gh.forget).toHaveBeenCalledTimes(1);
    live.useGh = true;
    await connection.authFor("octocat");
    expect(gh.forget).toHaveBeenCalledTimes(2);
  });

  it("never asks gh on an exposed run, for a read or the inbox, and says gh is off", async () => {
    const { connection, gh, vault } = connectionWith(READY, ["remote-debugging-port"]);
    expect(await connection.authFor("octocat")).toBeNull();
    expect(await connection.inboxAsk("someone")).toEqual({ kind: "login", login: "someone" });
    vault.add(token(null));
    expect(await connection.authFor("octocat")).toMatchObject({ kind: "token", scope: "*" });
    expect((await connection.status()).gh).toEqual({ kind: "off" });
    expect((await connection.recheck()).gh).toEqual({ kind: "off" });
    expect(gh.state).not.toHaveBeenCalled();
    expect(gh.recheck).not.toHaveBeenCalled();
  });
});

describe("inboxAsk", () => {
  it("asks as the reader through gh when it is ready, and by the login anonymously otherwise", async () => {
    expect(await connectionWith(READY).connection.inboxAsk("someone")).toEqual({
      kind: "me",
      auth: { kind: "gh", login: "octocat" },
    });
    for (const state of [
      { kind: "off" },
      { kind: "missing" },
      { kind: "tooOld" },
      { kind: "signedOut", why: "error" },
    ] satisfies GhState[]) {
      const { connection, vault } = connectionWith(state);
      vault.add(token(null));
      expect(await connection.inboxAsk("someone")).toEqual({ kind: "login", login: "someone" });
    }
  });

  it("asks as gh when it is ready, whatever tokens are pasted beside it", async () => {
    const { connection, vault } = connectionWith(READY);
    vault.add(token(null));
    vault.add(token("acme"));
    expect(await connection.inboxAsk("someone")).toEqual({
      kind: "me",
      auth: { kind: "gh", login: "octocat" },
    });
  });

  it("asks about nobody without gh and without a username", async () => {
    expect(await connectionWith({ kind: "missing" }).connection.inboxAsk(undefined)).toEqual({
      kind: "nobody",
    });
    expect(await connectionWith(READY).connection.inboxAsk(undefined)).toEqual({
      kind: "me",
      auth: { kind: "gh", login: "octocat" },
    });
  });
});

describe("queueAsk", () => {
  it("asks as the reader's gh, under the login it is signed in as", async () => {
    expect(await connectionWith(READY).connection.queueAsk()).toEqual({
      kind: "me",
      auth: { kind: "gh", login: "octocat" },
      login: "octocat",
    });
  });

  it("asks as gh when it is ready, whatever tokens are pasted beside it", async () => {
    // A pasted token never asks the queue: a classic one first would make the ask a token's,
    // which has no login to search by, and the queue would answer nobody with gh ready.
    for (const pasted of [[null], ["acme"], [null, "acme"]] as const) {
      const { connection, vault } = connectionWith(READY);
      for (const owner of pasted) {
        vault.add(token(owner));
      }
      expect(await connection.queueAsk()).toEqual({
        kind: "me",
        auth: { kind: "gh", login: "octocat" },
        login: "octocat",
      });
    }
  });

  it("asks nobody without a ready gh, whatever tokens are pasted", async () => {
    for (const state of [
      { kind: "off" },
      { kind: "missing" },
      { kind: "tooOld" },
      { kind: "signedOut", why: "none" },
    ] satisfies GhState[]) {
      const { connection, vault } = connectionWith(state);
      vault.add(token(null));
      vault.add(token("acme"));
      expect(await connection.queueAsk()).toEqual({ kind: "nobody" });
    }
  });

  it("asks nobody on an exposed run, and never asks gh", async () => {
    const { connection, gh } = connectionWith(READY, ["remote-debugging-port"]);
    expect(await connection.queueAsk()).toEqual({ kind: "nobody" });
    expect(gh.state).not.toHaveBeenCalled();
  });
});

describe("status", () => {
  it("describes gh without its version, and recheck detects again", async () => {
    const { connection, gh, set } = connectionWith(READY);
    expect(await connection.status()).toEqual({
      tokens: [],
      gh: { kind: "ready", login: "octocat" },
      exposedBy: [],
    });
    set({ kind: "signedOut", why: "refreshExpired" });
    expect((await connection.recheck()).gh).toEqual({ kind: "signedOut", why: "refreshExpired" });
    expect(gh.recheck).toHaveBeenCalledTimes(1);
  });
});

describe("connectionChanged", () => {
  const base: GitHubStatus = {
    tokens: [],
    gh: { kind: "ready", login: "octocat" },
    exposedBy: [],
  };
  const acme = { kind: "fineGrained", login: "octocat", owner: "acme", expiresAt: null } as const;
  const classic = { kind: "classic", login: "octocat", owner: null, expiresAt: null } as const;

  it("is false for the same description, in another object, tokens in another order", () => {
    expect(
      connectionChanged(
        { ...base, tokens: [acme, classic] },
        { ...base, gh: { kind: "ready", login: "octocat" }, tokens: [classic, acme] },
      ),
    ).toBe(false);
  });

  it("is true when gh's kind changes, and when only why it is signed out changes", () => {
    expect(connectionChanged(base, { ...base, gh: { kind: "signedOut", why: "error" } })).toBe(
      true,
    );
    expect(
      connectionChanged(
        { ...base, gh: { kind: "signedOut", why: "none" } },
        { ...base, gh: { kind: "signedOut", why: "error" } },
      ),
    ).toBe(true);
  });

  it("is true for another login, and false for the same login in another case", () => {
    expect(connectionChanged(base, { ...base, gh: { kind: "ready", login: "hubot" } })).toBe(true);
    expect(connectionChanged(base, { ...base, gh: { kind: "ready", login: "OctoCat" } })).toBe(
      false,
    );
  });

  it("is true when a token is added or removed", () => {
    expect(connectionChanged(base, { ...base, tokens: [acme] })).toBe(true);
    expect(
      connectionChanged({ ...base, tokens: [acme, classic] }, { ...base, tokens: [acme] }),
    ).toBe(true);
  });

  it("is false on an exposed run, where gh reads off whatever it is", () => {
    const exposed: GitHubStatus = {
      tokens: [],
      gh: { kind: "off" },
      exposedBy: ["remote-debugging-port"],
    };
    expect(connectionChanged(exposed, { ...exposed, exposedBy: ["remote-debugging-port"] })).toBe(
      false,
    );
    expect(connectionChanged(exposed, { ...exposed, exposedBy: [] })).toBe(true);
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
    goStale({ kind: "signedOut", why: "error" });
    goStale({ kind: "signedOut", why: "error" });
    await vi.advanceTimersByTimeAsync(TELL_COALESCE_MS);
    expect(changed).toHaveBeenCalledTimes(1);
    expect((await connection.status()).gh).toEqual({ kind: "signedOut", why: "error" });
    goStale({ kind: "signedOut", why: "error" });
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
    await connection.inboxAsk(undefined);
    await connection.authFor("acme");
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

  it("tells nothing when the window asked again before the change was told", async () => {
    vi.useFakeTimers();
    const { connection, goStale, changed } = connectionWith(READY);
    await connection.status();
    goStale({ kind: "missing" });
    await connection.status();
    await vi.advanceTimersByTimeAsync(TELL_COALESCE_MS);
    expect(changed).not.toHaveBeenCalled();
  });

  it("never asks gh on an exposed run when told it went stale, and tells nothing", async () => {
    vi.useFakeTimers();
    const { connection, gh, goStale, changed } = connectionWith(READY, ["remote-debugging-port"]);
    await connection.status();
    goStale({ kind: "signedOut", why: "error" });
    await vi.advanceTimersByTimeAsync(TELL_COALESCE_MS);
    expect(gh.state).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });
});
