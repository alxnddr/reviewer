import { describe, expect, it } from "vitest";
import type { GhStatus, GitHubStatus } from "../../../shared/github-posting";
import { githubStatus } from "../stores/__fixtures__/github";
import { ghLocationValue, githubTab, githubTabState, type GitHubTab } from "./github-settings-tab";
import { filterSettings, SETTING_ENTRIES, type SettingEntry } from "./settings-catalog";

// The audit's table for Settings ▸ GitHub, one test per state: which rows stand under the
// connection line, and how the token block and the Advanced fold are drawn.

const TAB = SETTING_ENTRIES.filter((entry) => entry.group === "github");
const TOKEN = { kind: "fineGrained", login: "sam", owner: "acme", expiresAt: null } as const;

type Drawn = {
  rows: string[];
  tokens: GitHubTab["tokens"];
  advanced: GitHubTab["advanced"];
  advancedRows: string[];
};

function keys(entries: readonly SettingEntry[]): string[] {
  return entries.map((entry) => entry.key);
}

function drawn(status: GitHubStatus | null, query = ""): Drawn {
  const tab = githubTab(
    filterSettings(TAB, query).filter((entry) => entry.group === "github"),
    status,
    query.trim() !== "",
  );
  return { ...tab, rows: keys(tab.rows), advancedRows: keys(tab.advancedRows) };
}

function withGh(gh: GhStatus, overrides: Partial<GitHubStatus> = {}): GitHubStatus {
  return githubStatus({ gh, ...overrides });
}

describe("githubTab, by state", () => {
  it("ready: the connection line alone, the token block and Advanced folded", () => {
    expect(drawn(withGh({ kind: "ready", login: "sam" }))).toEqual({
      rows: [],
      tokens: "folded",
      advanced: "folded",
      advancedRows: ["useGh", "ghLocation"],
    });
  });

  it("missing, no token: the username, Where gh is outside the fold, the token block open", () => {
    expect(drawn(withGh({ kind: "missing" }))).toEqual({
      rows: ["githubUsername", "ghLocation"],
      tokens: "open",
      advanced: "folded",
      advancedRows: ["useGh"],
    });
  });

  it("missing, with a token: the same, the token block open on the token", () => {
    expect(drawn(withGh({ kind: "missing" }, { tokens: [TOKEN] }))).toEqual(
      drawn(withGh({ kind: "missing" })),
    );
  });

  it.each(["none", "error", "refreshExpired"] as const)(
    "signed out (%s): the username, the token block and Advanced folded",
    (why) => {
      expect(drawn(withGh({ kind: "signedOut", why }))).toEqual({
        rows: ["githubUsername"],
        tokens: "folded",
        advanced: "folded",
        advancedRows: ["useGh", "ghLocation"],
      });
    },
  );

  it("too old: the username and Where gh is outside the fold, the token block folded", () => {
    expect(drawn(withGh({ kind: "tooOld" }))).toEqual({
      rows: ["githubUsername", "ghLocation"],
      tokens: "folded",
      advanced: "folded",
      advancedRows: ["useGh"],
    });
  });

  it("no answer to the sign-in check: as signed out", () => {
    expect(drawn(withGh({ kind: "signedOut", why: "timeout" }))).toEqual(
      drawn(withGh({ kind: "signedOut", why: "none" })),
    );
  });

  it("off: the username, the token block and Advanced open", () => {
    expect(drawn(withGh({ kind: "off" }))).toEqual({
      rows: ["githubUsername"],
      tokens: "open",
      advanced: "open",
      advancedRows: ["useGh", "ghLocation"],
    });
  });

  it("an exposed run: nothing under the connection line, whatever gh is", () => {
    expect(drawn(withGh({ kind: "missing" }, { exposedBy: ["remote-debugging-port"] }))).toEqual({
      rows: [],
      tokens: "hidden",
      advanced: "hidden",
      advancedRows: [],
    });
  });

  it("before main has said: drawn as connected, so the common answer moves nothing", () => {
    expect(githubTabState(null)).toEqual(githubTabState(withGh({ kind: "ready", login: "sam" })));
  });
});

describe("githubTab, searched", () => {
  it.each([
    ["ready", withGh({ kind: "ready", login: "sam" })],
    ["exposed", withGh({ kind: "missing" }, { exposedBy: ["SSLKEYLOGFILE"] })],
  ] as const)("finds the username row while %s, which hides it", (_state, status) => {
    expect(drawn(status, "username")).toEqual({
      rows: ["githubUsername"],
      tokens: githubTabState(status).tokens,
      advanced: "hidden",
      advancedRows: [],
    });
  });

  it("draws the rows a fold keeps shut flat, in catalog order", () => {
    const searched = drawn(withGh({ kind: "ready", login: "sam" }), "gh");
    expect(searched.rows).toEqual(["githubUsername", "useGh", "ghLocation"]);
    expect(searched.advanced).toBe("hidden");
  });
});

describe("Where gh is", () => {
  const CHOSEN = "/opt/homebrew/bin/gh";
  const at = (gh: GhStatus, chosenGh?: string): GitHubStatus =>
    githubStatus({ gh, ...(chosenGh === undefined ? {} : { chosenGh }) });

  it("says nothing until main answers", () => {
    expect(ghLocationValue(null)).toEqual({ kind: "unknown" });
  });

  it("says Found for you only for a gh main found with no file chosen", () => {
    expect(ghLocationValue(at({ kind: "ready", login: "sam" }))).toEqual({ kind: "found" });
    expect(ghLocationValue(at({ kind: "signedOut", why: "none" }))).toEqual({ kind: "found" });
    expect(ghLocationValue(at({ kind: "tooOld" }))).toEqual({ kind: "found" });
  });

  it("names the chosen file by its folder and name while main runs it", () => {
    expect(ghLocationValue(at({ kind: "ready", login: "sam" }, CHOSEN))).toEqual({
      kind: "runs",
      tail: "…/bin/gh",
    });
    expect(ghLocationValue(at({ kind: "tooOld" }, "/gh"))).toEqual({ kind: "runs", tail: "/gh" });
  });

  it("says Not found when there is no gh, chosen or not", () => {
    expect(ghLocationValue(at({ kind: "missing" }))).toEqual({ kind: "notFound" });
    expect(ghLocationValue(at({ kind: "missing" }, CHOSEN))).toEqual({ kind: "notFound" });
  });

  it("with Use gh off, names a chosen file without saying it runs, and otherwise says Not used", () => {
    expect(ghLocationValue(at({ kind: "off" }))).toEqual({ kind: "notUsed" });
    expect(ghLocationValue(at({ kind: "off" }, CHOSEN))).toEqual({
      kind: "chosen",
      tail: "…/bin/gh",
    });
  });
});
