import { describe, expect, it } from "vitest";
import { GIT_ENV_PINS, GIT_ENV_STRIP, gitArgv, hardenedGitEnv, rangeDiff } from "./git-diff";

describe("rangeDiff", () => {
  it("is the exact byte-stable diff command line over the three-dot range, ending with `--`", () => {
    expect(gitArgv(rangeDiff("a", "b"))).toEqual([
      "-c",
      "core.quotepath=false",
      "-c",
      "diff.noprefix=false",
      "-c",
      "diff.mnemonicPrefix=false",
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--find-renames",
      "--patch",
      "a...b",
      "--",
    ]);
  });
});

describe("hardenedGitEnv", () => {
  it("pins the hardening vars, overriding whatever the base env carries", () => {
    const base = { GIT_TERMINAL_PROMPT: "1", LC_ALL: "en_US.UTF-8", PATH: "/usr/bin" };
    expect(hardenedGitEnv(base)).toEqual({ PATH: "/usr/bin", ...GIT_ENV_PINS });
  });

  it("strips the GIT_* overrides that would redirect to a different repo", () => {
    const base = {
      GIT_DIR: "/other/.git",
      GIT_WORK_TREE: "/other",
      GIT_INDEX_FILE: "/other/.git/index",
      PATH: "/usr/bin",
    };
    const env = hardenedGitEnv(base);
    for (const key of GIT_ENV_STRIP) {
      expect(env[key]).toBeUndefined();
    }
    expect(env.PATH).toBe("/usr/bin");
  });

  it("returns a fresh object rather than mutating the base — the base is `process.env` at both call sites", () => {
    const base = { GIT_DIR: "/elsewhere/.git", LC_ALL: "en_US.UTF-8" };
    const env = hardenedGitEnv(base);
    expect(base).toEqual({ GIT_DIR: "/elsewhere/.git", LC_ALL: "en_US.UTF-8" });
    expect(env).not.toBe(base);
  });
});
