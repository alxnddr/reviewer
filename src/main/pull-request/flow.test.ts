import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { githubPullRequestOf, type PullRequest } from "../../shared/pull-request";
import { gitArgv } from "../../shared/node/git-diff";
import { createProcessRunner } from "../git/process-runner";
import { createGitRunner, type GitRunRequest, type GitRunner } from "../git/runner";
import { checkReviewSource } from "../review/source";
import type { CheckoutMemory } from "./checkouts";
import { checkoutKey } from "./checkouts";
import {
  adoptCheckout,
  cloneCheckout,
  cloneQueueKey,
  locateCheckout,
  type PullRequestDeps,
} from "./checkout";
import { preparePullRequest, readPullRequestHead, removePullRequestWorktree } from "./flow";
import { createKeyedQueue } from "./queue";
import { listPullRequestWorktrees, pullRequestOfWorktree, worktreeLocation } from "./worktrees";

const FIXTURE_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@test.local",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@test.local",
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: FIXTURE_ENV,
  }).trim();
}

type Result<T> = { ok: true; value: T } | { ok: false; failure: unknown };

function expectOk<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`Expected ok, got ${JSON.stringify(result.failure)}`);
  return result.value;
}

function expectFailure<T>(result: Result<T>): unknown {
  if (result.ok) throw new Error(`Expected a failure, got ${JSON.stringify(result.value)}`);
  return result.failure;
}

function memoryCheckouts(): CheckoutMemory & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    get: (target) => entries.get(checkoutKey(target)) ?? null,
    remember: (target, path) => {
      entries.set(checkoutKey(target), path);
    },
    forget: (target) => {
      entries.delete(checkoutKey(target));
    },
  };
}

const runner = createGitRunner();

const SLOW_MS = 30_000;

function pr(number: number): PullRequest {
  return githubPullRequestOf({ owner: "Acme", repo: "Widget" }, number);
}
const PR_7 = pr(7);

let root: string;
let hub: string;
let user: string;
let forky: string;
let stranger: string;
let worktrees: string;
let hookMarker: string;
let previousGlobalConfig: string | undefined;
let prSha: string;
let mainSha: string;

function refsOutsideRvw(repo: string): string {
  return git(repo, "for-each-ref", "--format=%(refname) %(objectname)")
    .split("\n")
    .filter((line) => !line.startsWith("refs/rvw/"))
    .join("\n");
}

function userState(): Record<string, string> {
  return {
    head: git(user, "rev-parse", "HEAD"),
    branch: git(user, "branch", "--show-current"),
    status: git(user, "status", "--porcelain"),
    uncommitted: readFileSync(join(user, "README.md"), "utf8"),
    untracked: readFileSync(join(user, "notes.txt"), "utf8"),
    refs: refsOutsideRvw(user),
    stash: git(user, "stash", "list", "--format=%H %s"),
  };
}

function depsWith(overrides: Partial<PullRequestDeps> = {}): PullRequestDeps {
  return {
    runner,
    knownRepoPaths: () => Promise.resolve([stranger, user]),
    openRepoPaths: () => [],
    checkouts: memoryCheckouts(),
    worktreesRoot: () => Promise.resolve(worktrees),
    sshHosts: () => Promise.resolve(new Map()),
    ...overrides,
  };
}

function openPullRequest(number: number): void {
  git(hub, "update-ref", `refs/pull/${number}/head`, prSha);
}

function pushPullRequest(number: number, file: string): string {
  const seed = join(root, "seed");
  git(seed, "checkout", "-q", "feature");
  writeFileSync(join(seed, file), `${file}\n`);
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", `touch ${file}`);
  const sha = git(seed, "rev-parse", "HEAD");
  git(seed, "push", "-q", "--force", hub, `HEAD:refs/pull/${number}/head`);
  git(seed, "checkout", "-q", "main");
  return sha;
}

function request(number: number, repoPath = user, base = "main") {
  return { pullRequest: pr(number), checkout: { repoPath, remote: "origin" }, base };
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "reviewer-pr-flow-")));
  hub = join(root, "github", "widget.git");
  worktrees = join(root, "worktrees");
  hookMarker = join(root, "HOOK_RAN");
  mkdirSync(worktrees);

  const seed = join(root, "seed");
  mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, "README.md"), "widget\n");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "init");
  git(seed, "checkout", "-q", "-b", "feature");
  writeFileSync(join(seed, "feature.txt"), "feature\n");
  mkdirSync(join(seed, ".husky"));
  writeFileSync(
    join(seed, ".husky", "post-checkout"),
    `#!/bin/sh\necho "PR HOOK RAN in $PWD" >> "${hookMarker}"\n`,
  );
  chmodSync(join(seed, ".husky", "post-checkout"), 0o755);
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "feature");
  prSha = git(seed, "rev-parse", "HEAD");
  git(seed, "checkout", "-q", "main");
  mkdirSync(join(root, "github"));
  git(root, "clone", "-q", "--bare", seed, hub);
  openPullRequest(7);
  git(hub, "config", "uploadpack.allowFilter", "true");
  git(hub, "config", "uploadpack.allowAnySHA1InWant", "true");

  const config = join(root, "gitconfig");
  writeFileSync(
    config,
    [
      `[url "file://${hub}"]`,
      "\tinsteadOf = git@github.com:Acme/Widget.git",
      "\tinsteadOf = https://github.com/acme/widget.git",
      "\tinsteadOf = https://github.com/Acme/Widget.git",
      "\tinsteadOf = https://github.com/acme/.github.git",
      "\tinsteadOf = https://github.com/acme/x.lock.git",
      "\tinsteadOf = https://github.com/acme/a..b.git",
      "[user]",
      "\tname = Fixture",
      "\temail = fixture@test.local",
      "",
    ].join("\n"),
  );
  previousGlobalConfig = process.env["GIT_CONFIG_GLOBAL"];
  process.env["GIT_CONFIG_GLOBAL"] = config;

  user = join(root, "user");
  git(root, "clone", "-q", hub, user);
  git(user, "remote", "set-url", "origin", "git@github.com:Acme/Widget.git");
  git(user, "config", "core.hooksPath", ".husky");
  git(user, "checkout", "-q", "-b", "mine");
  writeFileSync(join(user, "mine.txt"), "mine\n");
  git(user, "add", ".");
  git(user, "commit", "-q", "-m", "mine");
  writeFileSync(join(user, "mine.txt"), "stashed\n");
  git(user, "stash", "-q");
  writeFileSync(join(user, "README.md"), "widget, edited and not committed\n");
  writeFileSync(join(user, "notes.txt"), "untracked notes\n");
  mainSha = git(user, "rev-parse", "origin/main");

  forky = join(root, "forky");
  git(root, "clone", "-q", hub, forky);
  git(forky, "remote", "set-url", "origin", "https://github.com/someone/widget.git");
  git(forky, "remote", "add", "upstream", "https://github.com/acme/widget.git");

  stranger = join(root, "stranger");
  mkdirSync(stranger);
  git(stranger, "init", "-q", "-b", "main");
  git(stranger, "remote", "add", "origin", "https://github.com/other/thing.git");
}, SLOW_MS);

afterAll(() => {
  if (previousGlobalConfig === undefined) {
    delete process.env["GIT_CONFIG_GLOBAL"];
  } else {
    process.env["GIT_CONFIG_GLOBAL"] = previousGlobalConfig;
  }
  rmSync(root, { recursive: true, force: true });
});

describe("worktreeLocation", () => {
  it("lays a pull request out as <owner>/<repo>-<n>, lowercased, and reads it back", () => {
    const path = worktreeLocation(worktrees, PR_7);
    expect(path).toBe(join(worktrees, "acme", "widget-7"));
    expect(pullRequestOfWorktree(worktrees, path)).toEqual({
      host: "github.com",
      owner: "acme",
      repo: "widget",
      number: 7,
    });
  });

  it("keeps owners and repositories with dashes apart", () => {
    const a = worktreeLocation(worktrees, githubPullRequestOf({ owner: "a-b", repo: "c" }, 1));
    const b = worktreeLocation(worktrees, githubPullRequestOf({ owner: "a", repo: "b-c" }, 1));
    expect(a).not.toBe(b);
    expect(pullRequestOfWorktree(worktrees, b)).toMatchObject({ owner: "a", repo: "b-c" });
  });

  it("refuses to read anything outside the root, or not shaped like a worktree, as one", () => {
    expect(pullRequestOfWorktree(worktrees, join(root, "user"))).toBeNull();
    expect(pullRequestOfWorktree(worktrees, join(worktrees, "acme"))).toBeNull();
    expect(pullRequestOfWorktree(worktrees, join(worktrees, "acme", "widget"))).toBeNull();
    expect(pullRequestOfWorktree(worktrees, join(worktrees, "..", "user", "x-1"))).toBeNull();
  });
});

describe("locateCheckout", () => {
  it("finds a known checkout whose remote names the repository, in any spelling and case", async () => {
    const located = expectOk(await locateCheckout(depsWith(), PR_7));
    expect(located).toEqual({
      kind: "found",
      checkout: { repo: { path: user, name: "user" }, remote: "origin" },
      base: { name: "main", from: "remoteHead" },
    });
  });

  it("picks the remote that names the repository, not origin, in a fork", async () => {
    const located = expectOk(
      await locateCheckout(depsWith({ knownRepoPaths: () => Promise.resolve([forky]) }), PR_7),
    );
    expect(located).toMatchObject({ kind: "found", checkout: { remote: "upstream" } });
  });

  it("matches an ssh host alias through what ssh says it connects to, and asks about nothing else", async () => {
    const aliased = join(root, "aliased");
    mkdirSync(aliased);
    git(aliased, "init", "-q", "-b", "main");
    git(aliased, "remote", "add", "origin", "git@github.com-work:acme/widget.git");
    git(aliased, "remote", "add", "mirror", "https://github.com/other/thing.git");
    const asked: string[][] = [];
    const known = { knownRepoPaths: () => Promise.resolve([aliased]) };

    const viaSsh = depsWith({
      ...known,
      sshHosts: (aliases) => {
        asked.push([...aliases]);
        return Promise.resolve(new Map([["github.com-work", "github.com"]]));
      },
    });
    expect(expectOk(await locateCheckout(viaSsh, PR_7))).toMatchObject({
      kind: "found",
      checkout: { repo: { path: aliased }, remote: "origin" },
    });
    expect(asked).toEqual([["github.com-work"]]);

    expect(expectOk(await locateCheckout(depsWith(known), PR_7))).toEqual({ kind: "notFound" });
    const elsewhere = depsWith({
      ...known,
      sshHosts: () => Promise.resolve(new Map([["github.com-work", "gitlab.com"]])),
    });
    expect(expectOk(await locateCheckout(elsewhere, PR_7))).toEqual({ kind: "notFound" });
  });

  it("answers notFound when no known repository matches", async () => {
    const located = expectOk(
      await locateCheckout(depsWith({ knownRepoPaths: () => Promise.resolve([stranger]) }), PR_7),
    );
    expect(located).toEqual({ kind: "notFound" });
  });

  it("prefers the remembered checkout, and forgets one that is wrong rather than unreachable", async () => {
    const checkouts = memoryCheckouts();
    const deps = depsWith({ checkouts });
    checkouts.remember(PR_7, forky);
    expect(expectOk(await locateCheckout(deps, PR_7))).toMatchObject({
      checkout: { repo: { path: forky } },
    });

    checkouts.remember(PR_7, stranger);
    expect(expectOk(await locateCheckout(deps, PR_7))).toMatchObject({
      checkout: { repo: { path: user } },
    });
    expect(checkouts.entries.size).toBe(0);
    const plain = join(root, "plain-directory");
    mkdirSync(plain);
    checkouts.remember(PR_7, plain);
    expectOk(await locateCheckout(deps, PR_7));
    expect(checkouts.entries.size).toBe(0);

    const unmounted = join(root, "Volumes", "External", "widget");
    checkouts.remember(PR_7, unmounted);
    expect(expectOk(await locateCheckout(deps, PR_7))).toMatchObject({
      checkout: { repo: { path: user } },
    });
    expect(checkouts.get(PR_7)).toBe(unmounted);
    const noGit = depsWith({
      checkouts,
      runner: missingGitRunner(),
    });
    checkouts.remember(PR_7, user);
    expect(expectOk(await locateCheckout(noGit, PR_7))).toEqual({ kind: "notFound" });
    expect(checkouts.get(PR_7)).toBe(user);
  });
});

describe("adoptCheckout", () => {
  it("refuses a located repository with no remote for the pull request, and remembers nothing", async () => {
    const checkouts = memoryCheckouts();
    const result = await adoptCheckout(depsWith({ checkouts }), PR_7, stranger);
    expect(expectFailure(result)).toEqual({ code: "noMatchingRemote", repo: stranger });
    expect(checkouts.entries.size).toBe(0);
  });

  it("remembers a located checkout for the repository's next pull request", async () => {
    const checkouts = memoryCheckouts();
    expectOk(await adoptCheckout(depsWith({ checkouts }), PR_7, join(user, ".")));
    expect(checkouts.entries.get("github.com/acme/widget")).toBe(user);
  });
});

describe("preparePullRequest", () => {
  it(
    "fetches into a worktree, runs no hook, keeps the reader's checkout, and never moves work",
    async () => {
      const before = userState();
      const deps = depsWith();

      const prepared = expectOk(await preparePullRequest(deps, request(7)));
      const path = join(worktrees, "acme", "widget-7");
      expect(prepared).toEqual({
        worktree: path,
        head: prSha,
        base: "origin/main",
        change: "created",
      });
      expect(git(path, "rev-parse", "HEAD")).toBe(prSha);
      expect(git(path, "branch", "--show-current")).toBe("");
      expect(git(user, "rev-parse", "refs/rvw/pr/acme/widget/7")).toBe(prSha);
      expect(git(user, "rev-parse", "refs/remotes/origin/main")).toBe(mainSha);
      expect(existsSync(join(path, ".husky", "post-checkout"))).toBe(true);
      expect(existsSync(hookMarker)).toBe(false);
      expect(userState()).toEqual(before);

      expect(expectOk(await readPullRequestHead(runner, path, PR_7))).toBe(prSha);
      expect(expectOk(await readPullRequestHead(runner, user, PR_7))).toBe(prSha);
      expect(expectOk(await readPullRequestHead(runner, user, pr(70)))).toBeNull();

      expect(
        expectOk(
          await locateCheckout(depsWith({ knownRepoPaths: () => Promise.resolve([path]) }), PR_7),
        ),
      ).toMatchObject({ kind: "found", checkout: { repo: { path: user } } });

      expect(expectOk(await preparePullRequest(deps, request(7))).change).toBe("current");

      const pushed = pushPullRequest(7, "second.txt");
      const moved = expectOk(await preparePullRequest(deps, request(7)));
      expect(moved).toMatchObject({ worktree: path, head: pushed, change: "moved" });
      expect(git(path, "rev-parse", "HEAD")).toBe(pushed);
      expect(existsSync(hookMarker)).toBe(false);

      const third = pushPullRequest(7, "third.txt");
      const refusesToMove = async (reason: string): Promise<void> => {
        expect(expectFailure(await preparePullRequest(deps, request(7)))).toEqual({
          code: "worktreeDirty",
          path,
          reason,
        });
        expect(git(path, "rev-parse", "HEAD")).toBe(pushed);
        expect(git(user, "rev-parse", "refs/rvw/pr/acme/widget/7")).toBe(third);
      };
      writeFileSync(join(path, "agent-notes.md"), "left by the agent\n");
      await refusesToMove("uncommitted");
      expect(readFileSync(join(path, "agent-notes.md"), "utf8")).toBe("left by the agent\n");
      rmSync(join(path, "agent-notes.md"));
      writeFileSync(join(path, "feature.txt"), "edited\n");
      await refusesToMove("uncommitted");
      git(path, "checkout", "--", "feature.txt");
      writeFileSync(join(path, "staged.txt"), "staged\n");
      git(path, "add", "staged.txt");
      await refusesToMove("uncommitted");
      git(path, "rm", "-q", "--cached", "staged.txt");
      rmSync(join(path, "staged.txt"));
      writeFileSync(join(path, "fix.txt"), "fix\n");
      git(path, "add", "fix.txt");
      git(path, "commit", "-q", "-m", "agent fix");
      const agentCommit = git(path, "rev-parse", "HEAD");
      expect(git(path, "status", "--porcelain")).toBe("");
      expect(expectFailure(await preparePullRequest(deps, request(7)))).toEqual({
        code: "worktreeDirty",
        path,
        reason: "commits",
      });
      expect(git(path, "rev-parse", "HEAD")).toBe(agentCommit);
      git(path, "switch", "-q", "--detach", pushed);

      git(path, "switch", "-q", "-c", "readers-branch");
      expect(expectFailure(await preparePullRequest(deps, request(7)))).toEqual({
        code: "worktreeOnBranch",
        path,
        branch: "readers-branch",
      });
      git(path, "switch", "-q", "--detach", pushed);
      git(user, "branch", "-q", "-D", "readers-branch");

      rmSync(path, { recursive: true, force: true });
      const remade = expectOk(await preparePullRequest(deps, request(7)));
      expect(remade).toMatchObject({ head: third, change: "created" });
      expect(git(path, "rev-parse", "HEAD")).toBe(third);

      expect(existsSync(hookMarker)).toBe(false);
      expect(userState()).toEqual(before);
    },
    SLOW_MS,
  );

  it("tells a missing pull request from a missing base", async () => {
    const deps = depsWith();
    expect(expectFailure(await preparePullRequest(deps, request(99)))).toEqual({
      code: "prNotFound",
    });
    expect(expectFailure(await preparePullRequest(deps, request(7, user, "nope")))).toEqual({
      code: "baseNotFound",
      base: "nope",
    });
  });

  it("re-matches the remote it is handed rather than trusting it", async () => {
    const deps = depsWith();
    expect(expectFailure(await preparePullRequest(deps, request(7, forky)))).toEqual({
      code: "noMatchingRemote",
      repo: forky,
    });
    expect(expectFailure(await preparePullRequest(deps, request(7, stranger)))).toEqual({
      code: "noMatchingRemote",
      repo: stranger,
    });
  });

  it("writes nothing over a directory, or a link, it did not make", async () => {
    openPullRequest(8);
    const taken = join(worktrees, "acme", "widget-8");
    mkdirSync(taken, { recursive: true });
    writeFileSync(join(taken, "mine.txt"), "someone's\n");
    expect(expectFailure(await preparePullRequest(depsWith(), request(8)))).toEqual({
      code: "worktreePathTaken",
      path: taken,
    });
    expect(readFileSync(join(taken, "mine.txt"), "utf8")).toBe("someone's\n");
    rmSync(taken, { recursive: true, force: true });

    symlinkSync(join(root, "nowhere"), taken);
    expect(expectFailure(await preparePullRequest(depsWith(), request(8)))).toEqual({
      code: "worktreePathTaken",
      path: taken,
    });
    rmSync(taken);
  });

  it("never moves the reader's own branches through a mirror-style fetch refspec", async () => {
    openPullRequest(12);
    const mirror = join(root, "mirror");
    git(root, "clone", "-q", hub, mirror);
    git(mirror, "remote", "set-url", "origin", "git@github.com:Acme/Widget.git");
    git(mirror, "config", "remote.origin.fetch", "+refs/heads/*:refs/heads/*");
    git(mirror, "checkout", "-q", "-b", "work");
    writeFileSync(join(mirror, "local.txt"), "local\n");
    git(mirror, "add", ".");
    git(mirror, "commit", "-q", "-m", "local main");
    const localMain = git(mirror, "rev-parse", "HEAD");
    git(mirror, "branch", "-f", "main", localMain);
    const before = refsOutsideRvw(mirror);

    expectOk(await preparePullRequest(depsWith(), request(12, mirror)));
    expect(git(mirror, "rev-parse", "main")).toBe(localMain);
    expect(refsOutsideRvw(mirror)).toBe(before);
  });

  it("reports a remote that is not there as such", async () => {
    const lost = join(root, "lost");
    git(root, "clone", "-q", hub, lost);
    git(lost, "remote", "set-url", "origin", "https://github.com/acme/widget");
    git(
      lost,
      "config",
      `url.file://${join(root, "nowhere.git")}.insteadOf`,
      "https://github.com/acme/widget",
    );
    const failure = expectFailure(await preparePullRequest(depsWith(), request(7, lost)));
    expect(failure).toEqual({ code: "git", failure: { code: "remoteNotFound" } });
  });

  it("answers cancelled, and runs nothing, once Cancel has fired", async () => {
    const cancel = new AbortController();
    cancel.abort();
    openPullRequest(13);
    expect(expectFailure(await preparePullRequest(depsWith(), request(13), cancel.signal))).toEqual(
      { code: "cancelled" },
    );
    expect(git(user, "for-each-ref", "refs/rvw/pr/acme/widget/13")).toBe("");
  });
});

describe("removePullRequestWorktree", () => {
  it(
    "refuses what it must not remove, and removes a worktree that holds nothing",
    async () => {
      openPullRequest(9);
      const before = userState();
      const prepared = expectOk(await preparePullRequest(depsWith(), request(9)));
      const path = prepared.worktree;
      const refuses = async (failure: unknown): Promise<void> => {
        expect(expectFailure(await removePullRequestWorktree(depsWith(), path))).toEqual(failure);
        expect(existsSync(path)).toBe(true);
      };

      expect(
        expectFailure(
          await removePullRequestWorktree(depsWith({ openRepoPaths: () => [path] }), path),
        ),
      ).toEqual({ code: "worktreeOpen", path });

      writeFileSync(join(path, "scratch.txt"), "work\n");
      await refuses({ code: "worktreeDirty", path, reason: "uncommitted" });
      rmSync(join(path, "scratch.txt"));
      writeFileSync(join(path, "feature.txt"), "edited\n");
      await refuses({ code: "worktreeDirty", path, reason: "uncommitted" });
      git(path, "checkout", "--", "feature.txt");
      writeFileSync(join(path, "staged.txt"), "staged\n");
      git(path, "add", "staged.txt");
      await refuses({ code: "worktreeDirty", path, reason: "uncommitted" });
      git(path, "rm", "-q", "--cached", "staged.txt");
      rmSync(join(path, "staged.txt"));
      writeFileSync(join(path, "fix.txt"), "fix\n");
      git(path, "add", "fix.txt");
      git(path, "commit", "-q", "-m", "agent fix");
      await refuses({ code: "worktreeDirty", path, reason: "commits" });
      expect(
        (await listPullRequestWorktrees(runner, worktrees)).find((row) => row.path === path),
      ).toMatchObject({ changes: "commits", branch: null });
      git(path, "switch", "-q", "--detach", prSha);

      expect(expectFailure(await removePullRequestWorktree(depsWith(), user))).toEqual({
        code: "notAWorktree",
        path: user,
      });
      const elsewhere = join(root, "readers-own-worktree");
      git(user, "worktree", "add", "-q", "--detach", elsewhere, mainSha);
      const planted = join(worktrees, "acme", "widget-99");
      symlinkSync(elsewhere, planted);
      expect(expectFailure(await removePullRequestWorktree(depsWith(), planted))).toEqual({
        code: "notAWorktree",
        path: planted,
      });
      expect(existsSync(join(elsewhere, "README.md"))).toBe(true);
      expect(
        (await listPullRequestWorktrees(runner, worktrees)).find((row) => row.path === planted),
      ).toMatchObject({ checkout: null });
      rmSync(planted);
      git(user, "worktree", "remove", elsewhere);

      expect(
        (await listPullRequestWorktrees(runner, worktrees)).find((row) => row.path === path),
      ).toEqual({
        path,
        pullRequest: { host: "github.com", owner: "acme", repo: "widget", number: 9 },
        checkout: user,
        head: prSha,
        changes: "none",
        branch: null,
        locked: null,
      });

      const origin = {
        repo: { path, name: "widget-9" },
        base: mainSha,
        head: prSha,
        patch: null,
        reviewedHead: prSha,
        pr: pr(9),
      };
      expect((await checkReviewSource(runner, path, origin)).kind).toBe("live");

      expect(expectOk(await removePullRequestWorktree(depsWith(), path))).toEqual({ path });
      expect(existsSync(path)).toBe(false);
      expect(git(user, "worktree", "list", "--porcelain")).not.toContain(path);
      expect(git(user, "rev-parse", "refs/rvw/pr/acme/widget/9")).toBe(prSha);
      expect((await checkReviewSource(runner, path, origin)).kind).toBe("repoMissing");
      expect(await checkReviewSource(runner, user, origin)).toEqual({
        kind: "live",
        repo: { path: user, name: "user" },
      });
      expect(existsSync(hookMarker)).toBe(false);
      expect(userState()).toEqual(before);
    },
    SLOW_MS,
  );

  it(
    "removes a worktree someone switched to a branch, and keeps the branch",
    async () => {
      openPullRequest(10);
      const path = expectOk(await preparePullRequest(depsWith(), request(10))).worktree;
      git(path, "switch", "-q", "-c", "kept-branch");
      expect(
        (await listPullRequestWorktrees(runner, worktrees)).find((row) => row.path === path),
      ).toMatchObject({ changes: "none", branch: "kept-branch" });
      expect(expectOk(await removePullRequestWorktree(depsWith(), path))).toEqual({ path });
      expect(git(user, "rev-parse", "kept-branch")).toBe(prSha);
      git(user, "branch", "-q", "-D", "kept-branch");
    },
    SLOW_MS,
  );
});

describe("a bare repository with worktrees", () => {
  it(
    "is found, adopted, given a worktree and has it removed, all from the bare directory",
    async () => {
      openPullRequest(11);
      const bare = join(root, "layout", "widget.git");
      mkdirSync(join(root, "layout"));
      git(root, "clone", "-q", "--bare", hub, bare);
      git(bare, "remote", "set-url", "origin", "https://github.com/acme/widget.git");
      const own = join(root, "layout", "main");
      git(bare, "worktree", "add", "-q", own, "main");
      const known = depsWith({ knownRepoPaths: () => Promise.resolve([own]) });

      const located = expectOk(await locateCheckout(known, pr(11)));
      expect(located).toMatchObject({
        kind: "found",
        checkout: { repo: { path: bare, name: "widget.git" }, remote: "origin" },
      });
      expect(expectOk(await adoptCheckout(known, pr(11), own))).toEqual(located);

      const prepared = expectOk(await preparePullRequest(known, request(11, bare)));
      expect(git(prepared.worktree, "rev-parse", "HEAD")).toBe(prSha);
      expect(
        (await listPullRequestWorktrees(runner, worktrees)).find(
          (row) => row.path === prepared.worktree,
        ),
      ).toMatchObject({ checkout: bare, changes: "none" });

      expect(expectOk(await removePullRequestWorktree(known, prepared.worktree))).toEqual({
        path: prepared.worktree,
      });
      expect(git(bare, "worktree", "list", "--porcelain")).not.toContain(prepared.worktree);
      expect(existsSync(hookMarker)).toBe(false);
    },
    SLOW_MS,
  );
});

describe("cloneCheckout", () => {
  it(
    "clones a partial copy into the picked folder and adopts it",
    async () => {
      const parent = join(root, "clones");
      mkdirSync(parent);
      const checkouts = memoryCheckouts();
      const located = expectOk(await cloneCheckout(depsWith({ checkouts }), PR_7, parent));
      const clone = join(parent, "Widget");
      expect(located).toMatchObject({
        kind: "found",
        checkout: { repo: { path: clone }, remote: "origin" },
      });
      expect(git(clone, "config", "remote.origin.promisor")).toBe("true");
      expect(checkouts.entries.get("github.com/acme/widget")).toBe(clone);

      expect(expectFailure(await cloneCheckout(depsWith(), PR_7, parent))).toEqual({
        code: "cloneTargetExists",
        path: clone,
      });
      expect(existsSync(join(clone, ".git"))).toBe(true);
    },
    SLOW_MS,
  );
});

function rewritePullRequest(number: number, oldHead: string): string {
  const seed = join(root, "seed");
  const rewritten = git(
    seed,
    "commit-tree",
    `${oldHead}^{tree}`,
    "-p",
    `${oldHead}^`,
    "-m",
    `rewritten ${number} ${Date.now()}`,
  );
  git(seed, "push", "-q", "--force", hub, `${rewritten}:refs/pull/${number}/head`);
  return rewritten;
}

function interceptingRunner(
  intercept: (request: GitRunRequest) => ReturnType<GitRunner["run"]> | null,
): GitRunner {
  return {
    ...runner,
    run: (spawned) => intercept(spawned) ?? runner.run(spawned),
  };
}

function missingGitRunner(): GitRunner {
  const engine = createProcessRunner((args, { cwd, env, detached }) =>
    spawn("/nonexistent/git", [...args], { cwd, env, detached, stdio: ["ignore", "pipe", "pipe"] }),
  );
  return { ...engine, run: (spawned) => engine.run(spawned, gitArgv(spawned)) };
}

describe("a pull request whose history was rewritten", () => {
  it(
    "is followed by a clean worktree, and its worktree can still be removed",
    async () => {
      const deps = depsWith();
      const first = pushPullRequest(14, "fourteen.txt");
      const path = expectOk(await preparePullRequest(deps, request(14))).worktree;
      expect(git(user, "rev-parse", "refs/rvw/placed/acme/widget/14")).toBe(first);

      const amended = rewritePullRequest(14, first);
      expect(expectOk(await preparePullRequest(deps, request(14)))).toMatchObject({
        head: amended,
        change: "moved",
      });
      expect(git(path, "rev-parse", "HEAD")).toBe(amended);

      rewritePullRequest(14, amended);
      git(user, "fetch", "-q", "--refmap=", hub, "+refs/pull/14/head:refs/rvw/pr/acme/widget/14");
      expect(
        (await listPullRequestWorktrees(runner, worktrees)).find((row) => row.path === path),
      ).toMatchObject({ changes: "none" });
      expect(expectOk(await removePullRequestWorktree(deps, path))).toEqual({ path });
      expect(git(user, "for-each-ref", "refs/rvw/placed/acme/widget/14")).toBe("");

      const again = expectOk(await preparePullRequest(deps, request(14))).worktree;
      writeFileSync(join(again, "mine.txt"), "mine\n");
      git(again, "add", "mine.txt");
      git(again, "commit", "-q", "-m", "reader's own");
      expect(expectFailure(await removePullRequestWorktree(deps, again))).toEqual({
        code: "worktreeDirty",
        path: again,
        reason: "commits",
      });
    },
    SLOW_MS,
  );
});

describe("a checkout that never finished", () => {
  it(
    "is never reported current, moved or removed while git holds it locked",
    async () => {
      openPullRequest(15);
      const deps = depsWith();
      const path = expectOk(await preparePullRequest(deps, request(15))).worktree;
      git(user, "worktree", "lock", "--reason", "initializing", path);
      const locked = { code: "worktreeLocked", path, checkout: user, reason: "initializing" };

      expect(expectFailure(await preparePullRequest(deps, request(15)))).toEqual(locked);
      pushPullRequest(15, "fifteen.txt");
      expect(expectFailure(await preparePullRequest(deps, request(15)))).toEqual(locked);
      expect(git(path, "rev-parse", "HEAD")).toBe(prSha);
      expect(expectFailure(await removePullRequestWorktree(deps, path))).toEqual(locked);
      expect(
        (await listPullRequestWorktrees(runner, worktrees)).find((row) => row.path === path),
      ).toMatchObject({ locked: "initializing" });

      git(user, "worktree", "unlock", path);
      expectOk(await removePullRequestWorktree(deps, path));
    },
    SLOW_MS,
  );

  it(
    "lets a checkout under way finish when Cancel fires, rather than leaving it half-made",
    async () => {
      openPullRequest(16);
      const cancel = new AbortController();
      let checkoutSignal: AbortSignal | undefined;
      const deps = depsWith({
        runner: interceptingRunner(({ subcommand, args, signal }) => {
          if (subcommand === "worktree" && args.includes("add")) {
            checkoutSignal = signal;
            cancel.abort();
          }
          return null;
        }),
      });
      const prepared = expectOk(await preparePullRequest(deps, request(16), cancel.signal));
      expect(prepared.change).toBe("created");
      expect(checkoutSignal).toBeUndefined();
      expect(git(prepared.worktree, "rev-parse", "HEAD")).toBe(prSha);
      expect(git(prepared.worktree, "status", "--porcelain")).toBe("");
      expect(git(user, "worktree", "list", "--porcelain")).not.toContain("locked");
    },
    SLOW_MS,
  );

  it(
    "removes what a cancelled clone left, so the retry is not refused",
    async () => {
      const parent = join(root, "cancelled-clones");
      mkdirSync(parent);
      const target = join(parent, "Widget");
      const deps = depsWith({
        runner: interceptingRunner(({ subcommand }) => {
          if (subcommand !== "clone") {
            return null;
          }
          mkdirSync(join(target, ".git"), { recursive: true });
          writeFileSync(join(target, "partial"), "half\n");
          return Promise.resolve({ ok: false, failure: { code: "cancelled" } });
        }),
      });
      expect(expectFailure(await cloneCheckout(deps, PR_7, parent))).toEqual({
        code: "cancelled",
      });
      expect(existsSync(target)).toBe(false);
      expectOk(await cloneCheckout(depsWith(), PR_7, parent));
      expect(existsSync(join(target, ".git"))).toBe(true);
    },
    SLOW_MS,
  );
});

describe("two clones into one folder", () => {
  it(
    "are queued, so one's failed cleanup never removes the other's directory",
    async () => {
      const parent = join(root, "racing-clones");
      mkdirSync(parent);
      const lower = githubPullRequestOf({ owner: "acme", repo: "widget" }, 7);
      expect(cloneQueueKey(parent, lower)).toBe(cloneQueueKey(parent, PR_7));

      let secondCloned = (): void => {};
      const secondDone = new Promise<void>((resolve) => {
        secondCloned = resolve;
      });
      const watched = depsWith({
        runner: {
          ...runner,
          run: async (spawned) => {
            const result = await runner.run(spawned);
            if (spawned.subcommand === "clone") secondCloned();
            return result;
          },
        },
      });
      const failing = depsWith({
        runner: interceptingRunner(({ subcommand }) => {
          if (subcommand !== "clone") {
            return null;
          }
          mkdirSync(join(parent, "Widget", ".git"), { recursive: true });
          const deadline = new Promise((resolve) => {
            setTimeout(resolve, 300);
          });
          return Promise.race([secondDone, deadline]).then(() => ({
            ok: false as const,
            failure: { code: "cancelled" as const },
          }));
        }),
      });
      const exclusive = createKeyedQueue();
      const [first, second] = await Promise.all([
        exclusive([cloneQueueKey(parent, PR_7)], () => cloneCheckout(failing, PR_7, parent)),
        exclusive([cloneQueueKey(parent, lower)], () => cloneCheckout(watched, lower, parent)),
      ]);
      expect(expectFailure(first)).toEqual({ code: "cancelled" });
      const clone = expectOk(second);
      expect(clone.kind).toBe("found");
      if (clone.kind !== "found") return;
      expect(git(clone.checkout.repo.path, "rev-parse", "--is-inside-work-tree")).toBe("true");
      expect(git(clone.checkout.repo.path, "config", "remote.origin.promisor")).toBe("true");
    },
    SLOW_MS,
  );
});

describe("a placed ref that could not be written", () => {
  it(
    "leaves a move reported as the move it was, and is written by the next run",
    async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        openPullRequest(18);
        const deps = depsWith();
        const path = expectOk(await preparePullRequest(deps, request(18))).worktree;
        const placedRef = "refs/rvw/placed/acme/widget/18";
        expect(git(user, "rev-parse", placedRef)).toBe(prSha);

        const pushed = pushPullRequest(18, "eighteen.txt");
        const refusing = depsWith({
          runner: interceptingRunner(({ subcommand, args }) =>
            subcommand === "update-ref" && args.includes(placedRef)
              ? Promise.resolve({
                  ok: false,
                  failure: { code: "exited", exitCode: 128, stderr: "fatal: cannot lock ref" },
                })
              : null,
          ),
        });
        expect(expectOk(await preparePullRequest(refusing, request(18)))).toMatchObject({
          worktree: path,
          head: pushed,
          change: "moved",
        });
        expect(git(path, "rev-parse", "HEAD")).toBe(pushed);
        expect(git(user, "rev-parse", placedRef)).toBe(prSha);
        expect(logged).toHaveBeenCalledWith(
          expect.stringContaining("placed ref"),
          expect.anything(),
        );

        expect(expectOk(await preparePullRequest(deps, request(18))).change).toBe("current");
        expect(git(user, "rev-parse", placedRef)).toBe(pushed);
      } finally {
        logged.mockRestore();
      }
    },
    SLOW_MS,
  );
});

describe("repository names git refuses as ref components", () => {
  it(
    "fetch, place, read back and remove for .github, x.lock and a..b",
    async () => {
      const odd = join(root, "odd-names");
      git(root, "clone", "-q", hub, odd);
      git(odd, "remote", "remove", "origin");
      const names = [
        { remote: "dot", repo: ".github", ref: "%2egithub" },
        { remote: "lock", repo: "x.lock", ref: "x%2elock" },
        { remote: "dots", repo: "a..b", ref: "a%2e%2eb" },
      ];
      for (const { remote, repo } of names) {
        git(odd, "remote", "add", remote, `https://github.com/acme/${repo}.git`);
      }
      openPullRequest(17);
      const deps = depsWith({ knownRepoPaths: () => Promise.resolve([odd]) });
      for (const { remote, repo, ref } of names) {
        const target = githubPullRequestOf({ owner: "acme", repo }, 17);
        expect(expectOk(await locateCheckout(deps, target))).toMatchObject({
          checkout: { repo: { path: odd }, remote },
        });
        const prepared = expectOk(
          await preparePullRequest(deps, {
            pullRequest: target,
            checkout: { repoPath: odd, remote },
            base: "main",
          }),
        );
        expect(prepared.worktree).toBe(join(worktrees, "acme", `${repo}-17`));
        expect(git(odd, "rev-parse", `refs/rvw/pr/acme/${ref}/17`)).toBe(prSha);
        expect(git(odd, "rev-parse", `refs/rvw/placed/acme/${ref}/17`)).toBe(prSha);
        expect(expectOk(await readPullRequestHead(runner, prepared.worktree, target))).toBe(prSha);
        expect(
          (await listPullRequestWorktrees(runner, worktrees)).find(
            (row) => row.path === prepared.worktree,
          ),
        ).toMatchObject({ pullRequest: { repo }, checkout: odd, changes: "none" });
        expect(expectOk(await removePullRequestWorktree(deps, prepared.worktree))).toEqual({
          path: prepared.worktree,
        });
      }
    },
    SLOW_MS,
  );
});
