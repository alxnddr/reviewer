import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { LocalBranchesResponse } from "../../shared/local-branches-ipc";
import { NO_PROGRESS } from "../../shared/review-progress";
import { createGitRunner } from "../git/runner";
import { branchHistoryLocation, branchLocation } from "./locations";
import { locateBranchCheckout, prepareLocalBranch, type LocalBranchDeps } from "./prepare";
import { scanLocalBranches } from "./scan";

// A branch made ready for review, against a real repository: one checked out in a linked
// worktree is reviewed there; one checked out nowhere gets main's own detached worktree at its
// tip, moved to the new tip on the next press.

vi.setConfig({ testTimeout: 30_000 });

const ME = "me@test.local";

let root: string;
let app: string;
let linked: string;
let deps: LocalBranchDeps;
let scan: LocalBranchesResponse;

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: ME,
      GIT_COMMITTER_EMAIL: ME,
    },
  }).trim();
}

function commitOn(branch: string, file: string): void {
  git(app, ["switch", "--quiet", branch]);
  writeFileSync(join(app, file), file);
  git(app, ["add", "."]);
  git(app, ["commit", "--quiet", "-m", file]);
  git(app, ["switch", "--quiet", "main"]);
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "reviewer-prepare-")));
  app = join(root, "projects", "app");
  linked = join(root, "projects", "app-wt");
  mkdirSync(app, { recursive: true });
  git(app, ["init", "--quiet", "-b", "main"]);
  git(app, ["config", "user.email", ME]);
  writeFileSync(join(app, "README.md"), "hello\n");
  git(app, ["add", "."]);
  git(app, ["commit", "--quiet", "-m", "first"]);
  git(app, ["branch", "feature"]);
  git(app, ["branch", "elsewhere"]);
  commitOn("feature", "feature.txt");
  commitOn("elsewhere", "elsewhere.txt");
  git(app, ["worktree", "add", "--quiet", linked, "elsewhere"]);
  const runner = createGitRunner();
  mkdirSync(join(root, "worktrees"));
  scan = await scanLocalBranches(
    runner,
    [join(root, "projects")],
    new Date(),
    join(root, "worktrees"),
  );
  mkdirSync(join(root, "history"));
  deps = {
    runner,
    scanner: { current: () => Promise.resolve(scan) },
    worktreesRoot: () => Promise.resolve(join(root, "worktrees")),
    history: {
      historyRoot: () => Promise.resolve(join(root, "history")),
      listReviews: () =>
        Promise.resolve({ dir: root, reviews: [], truncated: 0, unreadable: false }),
      progress: {
        read: () => Promise.resolve(NO_PROGRESS),
        readPosted: () => Promise.resolve({ ok: true, record: null }),
      },
      openReviews: () => [],
      now: () => new Date("2026-12-14T09:00:00.000Z"),
    },
  };
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("prepareLocalBranch", () => {
  it("reviews a branch checked out in a linked worktree where it is, and writes its history", async () => {
    const answer = await prepareLocalBranch(deps, app, "elsewhere");
    const history = branchHistoryLocation(join(root, "history"), app, "elsewhere");
    expect(answer).toEqual({
      ok: true,
      value: {
        checkout: linked,
        head: git(app, ["rev-parse", "refs/heads/elsewhere"]),
        base: "main",
        history,
      },
    });
    expect(readFileSync(history, "utf8")).toContain(
      "No review of this branch was made in Reviewer before this one.",
    );
  });

  it("puts a branch checked out nowhere in main's own worktree at its tip, and moves it to the next tip", async () => {
    const worktree = branchLocation(join(root, "worktrees"), app, "feature");
    const first = await prepareLocalBranch(deps, app, "feature");
    expect(first.ok && first.value.checkout).toBe(worktree);
    expect(git(worktree, ["rev-parse", "HEAD"])).toBe(
      git(app, ["rev-parse", "refs/heads/feature"]),
    );
    expect(git(worktree, ["branch", "--show-current"])).toBe("");
    expect(await locateBranchCheckout(deps, app, "feature")).toBe(worktree);

    commitOn("feature", "more.txt");
    const tip = git(app, ["rev-parse", "refs/heads/feature"]);
    const second = await prepareLocalBranch(deps, app, "feature");
    expect(second).toEqual({
      ok: true,
      value: {
        checkout: worktree,
        head: tip,
        base: "main",
        history: branchHistoryLocation(join(root, "history"), app, "feature"),
      },
    });
    expect(git(worktree, ["rev-parse", "HEAD"])).toBe(tip);
  });

  it("refuses a repository the scan did not find, and a branch it does not have", async () => {
    expect(await prepareLocalBranch(deps, join(root, "projects"), "feature")).toEqual({
      ok: false,
      failure: { code: "notScanned" },
    });
    expect(await locateBranchCheckout(deps, join(root, "projects"), "feature")).toBeNull();
    expect(await prepareLocalBranch(deps, app, "nope")).toEqual({
      ok: false,
      failure: { code: "noSuchBranch" },
    });
  });
});
