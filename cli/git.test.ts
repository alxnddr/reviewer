import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GIT_ENV_PINS } from "../src/shared/node/git-diff";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));

const { git } = await import("./git");
const spawnSyncMock = vi.mocked(spawnSync);

const TIMED_OUT = {
  pid: 1,
  output: [],
  stdout: "",
  stderr: "",
  status: null,
  signal: "SIGTERM" as const,
  error: Object.assign(new Error("spawnSync git ETIMEDOUT"), { code: "ETIMEDOUT" }),
};

afterEach(() => {
  spawnSyncMock.mockReset();
});

describe("git", () => {
  it("bounds every spawn with a deadline", () => {
    spawnSyncMock.mockReturnValue({
      pid: 1,
      output: [],
      stdout: "git version 2.0.0\n",
      stderr: "",
      status: 0,
      signal: null,
    });

    expect(git({}, "/repo", { subcommand: "rev-parse", args: ["--show-toplevel"] })).toEqual({
      ok: true,
      stdout: "git version 2.0.0\n",
    });
    expect(spawnSyncMock.mock.calls[0]?.[2]?.timeout).toBe(30_000);
  });

  it("spawns into the environment it was handed, hardened — never the CLI's own", () => {
    spawnSyncMock.mockReturnValue({
      pid: 1,
      output: [],
      stdout: "",
      stderr: "",
      status: 0,
      signal: null,
    });

    git({ PATH: "/usr/bin", GIT_DIR: "/elsewhere/.git", RVW_TEST_MARKER: "1" }, "/repo", {
      subcommand: "rev-parse",
      args: ["--show-toplevel"],
    });

    expect(spawnSyncMock.mock.calls[0]?.[2]?.env).toEqual({
      PATH: "/usr/bin",
      RVW_TEST_MARKER: "1",
      ...GIT_ENV_PINS,
    });
  });

  it("names a git that ran past the deadline rather than reporting an opaque failure", () => {
    spawnSyncMock.mockReturnValue(TIMED_OUT);

    const captured = git({}, "/repo", { subcommand: "rev-parse", args: ["--show-toplevel"] });
    expect(captured.ok).toBe(false);
    if (!captured.ok) {
      expect(captured.message).toContain("git rev-parse --show-toplevel");
      expect(captured.message).toContain("did not finish within 30s");
    }
  });

  it("refuses, before any spawn, a subcommand or a config read it does not name", () => {
    const forged: unknown = JSON.parse('{"subcommand":"credential","args":["fill"]}');
    expect(git({}, "/repo", forged as { subcommand: "rev-parse"; args: [] })).toEqual({
      ok: false,
      message: "git credential is not a command rvw runs",
    });
    const key: unknown = JSON.parse('"credential.https://github.com.helper"');
    expect(
      git({}, "/repo", { subcommand: "config", args: ["--get", key as "branch.x.merge"] }),
    ).toEqual({ ok: false, message: "git config is not a command rvw runs" });
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });
});
