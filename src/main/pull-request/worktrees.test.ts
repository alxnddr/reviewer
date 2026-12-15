import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { githubPullRequestOf } from "../../shared/pull-request";
import { pullRequestOfWorktree, worktreeLocation } from "./worktrees";

const ROOT = "/scratch";
const WORKTREES = join(ROOT, "worktrees");

describe("worktreeLocation", () => {
  it("lays a pull request out as <owner>/<repo>-<n>, lowercased, and reads it back", () => {
    const path = worktreeLocation(
      WORKTREES,
      githubPullRequestOf({ owner: "Acme", repo: "Widget" }, 7),
    );
    expect(path).toBe(join(WORKTREES, "acme", "widget-7"));
    expect(pullRequestOfWorktree(WORKTREES, path)).toEqual({
      host: "github.com",
      owner: "acme",
      repo: "widget",
      number: 7,
    });
  });

  it("refuses to read anything outside the root, or not shaped like a worktree, as one", () => {
    expect(pullRequestOfWorktree(WORKTREES, join(ROOT, "user"))).toBeNull();
    expect(pullRequestOfWorktree(WORKTREES, join(WORKTREES, "acme"))).toBeNull();
    expect(pullRequestOfWorktree(WORKTREES, join(WORKTREES, "acme", "widget"))).toBeNull();
    expect(pullRequestOfWorktree(WORKTREES, join(WORKTREES, "..", "user", "x-1"))).toBeNull();
  });
});
