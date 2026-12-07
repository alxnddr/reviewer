import { describe, expect, it, vi } from "vitest";
import { createGitHubConnection } from "./connection";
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
  const gh = {
    state: vi.fn(() => Promise.resolve(current)),
    recheck: vi.fn(() => Promise.resolve(current)),
    forget: vi.fn(),
  } satisfies Pick<Gh, "state" | "recheck" | "forget">;
  return { gh, set: (next: GhState) => (current = next) };
}

function connectionWith(state: GhState, exposedBy: readonly string[] = []) {
  const vault = createCredentialVault();
  const { gh, set } = fakeGh(state);
  const live = { useGh: true, chosenGh: null as string | null };
  const connection = createGitHubConnection({
    vault,
    gh,
    useGh: () => live.useGh,
    chosenGh: () => live.chosenGh,
    exposedBy: () => exposedBy,
  });
  return { connection, vault, gh, set, live };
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
