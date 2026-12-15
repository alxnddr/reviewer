import { describe, expect, it } from "vitest";
import {
  DIFF_ARGS,
  DIFF_CONFIG,
  GIT_ENV_PINS,
  GIT_ENV_STRIP,
  committedDiff,
  gitArgv,
  hardenedGitEnv,
  rangeDiff,
  rangeSpec,
} from "./git-diff";

describe("rangeSpec", () => {
  it("is three-dot, so a range is what head adds over the merge base", () => {
    expect(rangeSpec("main", "feature")).toBe("main...feature");
  });
});

describe("committedDiff", () => {
  it("wraps the revs in the pinned config and flags, terminated by `--`", () => {
    expect(gitArgv(committedDiff(["main...feature"]))).toEqual([
      ...DIFF_CONFIG,
      "diff",
      ...DIFF_ARGS,
      "main...feature",
      "--",
    ]);
  });

  it("ends with `--` so a rev that looks like a path can never be read as one", () => {
    expect(gitArgv(committedDiff(["main...feature"])).at(-1)).toBe("--");
  });

  it("is the exact command line the two runners spawned before the subcommand was split out", () => {
    expect(gitArgv(committedDiff(["a...b"]))).toEqual([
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

describe("rangeDiff", () => {
  it("is the committed diff over the three-dot range — one builder, both runners", () => {
    expect(rangeDiff("main", "feature")).toEqual(committedDiff([rangeSpec("main", "feature")]));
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

  it("leaves the rest of the base env untouched", () => {
    const base = { CUSTOM_VAR: "kept", PATH: "/usr/bin" };
    expect(hardenedGitEnv(base)).toEqual({ ...base, ...GIT_ENV_PINS });
  });

  it("returns a fresh object rather than mutating the base — the base is `process.env` at both call sites", () => {
    const base = { GIT_DIR: "/elsewhere/.git", LC_ALL: "en_US.UTF-8" };
    const env = hardenedGitEnv(base);
    expect(base).toEqual({ GIT_DIR: "/elsewhere/.git", LC_ALL: "en_US.UTF-8" });
    expect(env).not.toBe(base);
  });
});
