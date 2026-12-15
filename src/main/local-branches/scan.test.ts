import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createGitRunner } from "../git/runner";
import { configureAppStore } from "../store";
import { storeProjectFolders } from "./folders";
import { branchLocation } from "./locations";
import { scanLocalBranches } from "./scan";

// The projects scan against real repositories: one found three folders down, one hidden under
// `node_modules`, and a linked worktree inside the projects folder that is the same repository.

vi.setConfig({ testTimeout: 30_000 });

const ME = "me@test.local";
const DAY_MS = 24 * 60 * 60 * 1000;

let root: string;
let projects: string;
let app: string;
let linked: string;

function git(cwd: string, args: readonly string[], env: Record<string, string> = {}): string {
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
      ...env,
    },
  }).trim();
}

/** A commit on a new branch from main, `daysAgo` old, written by `email`. */
function branch(name: string, daysAgo: number, email = ME): void {
  const date = new Date(Date.now() - daysAgo * DAY_MS).toISOString();
  git(app, ["switch", "--quiet", "-c", name, "main"]);
  writeFileSync(join(app, `${name}.txt`), name);
  git(app, ["add", "."]);
  git(app, ["commit", "--quiet", "-m", name], {
    GIT_AUTHOR_EMAIL: email,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  });
  git(app, ["switch", "--quiet", "main"]);
}

function repoAt(path: string): void {
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--quiet", "-b", "main"]);
  git(path, ["config", "user.email", ME]);
  writeFileSync(join(path, "README.md"), "hello\n");
  git(path, ["add", "."]);
  git(path, ["commit", "--quiet", "-m", "first"]);
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "reviewer-scan-")));
  projects = join(root, "projects");
  app = join(projects, "group", "sub", "app");
  linked = join(projects, "app-wt");
  repoAt(app);
  repoAt(join(projects, "node_modules", "dep"));
  branch("feature", 2);
  branch("in-worktree", 1);
  branch("stale", 60);
  branch("theirs", 1, "someone@else.test");
  git(app, ["branch", "merged", "main"]);
  git(app, ["worktree", "add", "--quiet", linked, "in-worktree"]);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("scanLocalBranches", () => {
  it("lists the reader's recent branches ahead of main, and where one is checked out", async () => {
    const missing = join(root, "gone");
    const worktrees = join(root, "worktrees");
    const scan = await scanLocalBranches(
      createGitRunner(),
      [projects, missing],
      new Date(),
      worktrees,
    );
    const tipOf = (name: string): string => git(app, ["rev-parse", `refs/heads/${name}`]);
    const dateOf = (name: string): string => git(app, ["log", "-1", "--format=%cI", name]);
    expect(scan.repos).toEqual([
      { path: app, name: "app", defaultBranch: "main", base: "main", worktrees: [app, linked] },
    ]);
    expect(scan.branches).toEqual([
      {
        repo: app,
        name: "in-worktree",
        tip: tipOf("in-worktree"),
        committedAt: dateOf("in-worktree"),
        ahead: 1,
        checkedOutAt: linked,
        appWorktree: branchLocation(worktrees, app, "in-worktree"),
      },
      {
        repo: app,
        name: "feature",
        tip: tipOf("feature"),
        committedAt: dateOf("feature"),
        ahead: 1,
        checkedOutAt: null,
        appWorktree: branchLocation(worktrees, app, "feature"),
      },
    ]);
    expect(scan.unreadable).toEqual([missing]);
  });

  it("measures a branch against origin's default branch when local main was never pulled", async () => {
    const repo = join(root, "pulled", "svc");
    repoAt(repo);
    // Upstream moved on by two commits that local main never got; the branch is one past upstream.
    git(repo, ["switch", "--quiet", "-c", "upstream"]);
    for (const n of ["u1", "u2"]) {
      writeFileSync(join(repo, `${n}.txt`), n);
      git(repo, ["add", "."]);
      git(repo, ["commit", "--quiet", "-m", n]);
    }
    git(repo, ["update-ref", "refs/remotes/origin/main", "upstream"]);
    git(repo, ["switch", "--quiet", "-c", "mine"]);
    writeFileSync(join(repo, "mine.txt"), "mine");
    git(repo, ["add", "."]);
    git(repo, ["commit", "--quiet", "-m", "mine"]);
    git(repo, ["switch", "--quiet", "main"]);
    git(repo, ["branch", "--quiet", "-D", "upstream"]);

    const scan = await scanLocalBranches(
      createGitRunner(),
      [join(root, "pulled")],
      new Date(),
      join(root, "worktrees"),
    );
    expect(scan.repos.map((found) => found.base)).toEqual(["origin/main"]);
    expect(scan.branches.map(({ name, ahead }) => ({ name, ahead }))).toEqual([
      { name: "mine", ahead: 1 },
    ]);
  });
});

describe("storeProjectFolders", () => {
  it("keeps the folders across reads, once each, and forgets one removed", () => {
    configureAppStore({ directory: join(root, "store") });
    try {
      const folders = storeProjectFolders();
      expect(folders.add(["/a", "/b"])).toEqual(["/a", "/b"]);
      expect(folders.add(["/b", "/c"])).toEqual(["/a", "/b", "/c"]);
      expect(storeProjectFolders().list()).toEqual(["/a", "/b", "/c"]);
      expect(folders.remove("/b")).toEqual(["/a", "/c"]);
      expect(storeProjectFolders().list()).toEqual(["/a", "/c"]);
    } finally {
      configureAppStore();
    }
  });
});
