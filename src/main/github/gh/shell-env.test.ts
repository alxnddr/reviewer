import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isAlive } from "../gh-fixture";
import { findGh, fixedGhPaths, resolveShellEnv, shellEnvFrom } from "./shell-env";

// The login-shell read, against stand-in "shells" that are /bin/sh scripts: one that prints a
// banner around the real answer, one that never returns. Each is a newly written executable, so
// this file sets the spawn budget `gh.test.ts` explains.
vi.setConfig({ testTimeout: 120_000 });

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A "login shell" that runs `body` and then, if asked, the script it was handed. */
function fakeShell(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "rvw-shell-"));
  dirs.push(dir);
  const path = join(dir, "shell");
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const options = (shell: string, timeoutMs?: number, signal = new AbortController().signal) => ({
  shell,
  home: tmpdir(),
  user: "reader",
  tmpdir: tmpdir(),
  signal,
  killGraceMs: 200,
  ...(timeoutMs === undefined ? {} : { timeoutMs }),
});

/** A "shell" that starts a sleeper in its group, writes its pid to a file, and waits; with
 * `ignoreTerm`, it shrugs off SIGTERM as a hung startup file might. */
function hangingShell(ignoreTerm = false): { shell: string; sleeper: () => number } {
  const pidFile = join(tmpdir(), `rvw-shell-pid-${process.pid}-${Date.now()}-${Math.random()}`);
  const shell = fakeShell(
    `${ignoreTerm ? "trap '' TERM\n" : ""}/bin/sleep 600 &\necho $! > '${pidFile}'\nwait`,
  );
  return {
    shell,
    sleeper: () => {
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      rmSync(pidFile, { force: true });
      return pid;
    },
  };
}

/** Polls until the process is gone, or 5 s pass. */
async function gone(pid: number): Promise<boolean> {
  const until = Date.now() + 5_000;
  while (isAlive(pid) && Date.now() < until) {
    await delay(50);
  }
  return !isAlive(pid);
}

describe("shellEnvFrom", () => {
  it("reads the gh line and the environment between the sentinels, skipping what is around them", () => {
    expect(
      shellEnvFrom(
        "Welcome!\n\u001B[1m%\0RVW-ENV-START\0/opt/homebrew/bin/gh\n\0PATH=/opt/homebrew/bin:/usr/bin\0EMPTY=\0EQ=a=b\0\0RVW-ENV-END\0bye",
      ),
    ).toEqual({
      gh: "/opt/homebrew/bin/gh",
      env: { PATH: "/opt/homebrew/bin:/usr/bin", EMPTY: "", EQ: "a=b" },
    });
  });

  it("reads no gh when the shell found none or named something that is not a path", () => {
    expect(shellEnvFrom("\0RVW-ENV-START\0\0HOME=/h\0\0RVW-ENV-END\0")).toEqual({
      gh: null,
      env: { HOME: "/h" },
    });
    expect(shellEnvFrom("\0RVW-ENV-START\0gh: aliased to x\n\0\0RVW-ENV-END\0")?.gh).toBeNull();
  });

  it("is nothing without both sentinels", () => {
    expect(shellEnvFrom("")).toBeNull();
    expect(shellEnvFrom("\0RVW-ENV-START\0/usr/bin/gh\n\0HOME=/h\0")).toBeNull();
  });
});

describe("resolveShellEnv", () => {
  it("runs the script it is handed as a login shell, with a built environment", async () => {
    const shell = fakeShell(
      'echo "a banner from .zshrc"\n[ "$1" = "-ilc" ] && exec /bin/sh -c "$2"',
    );
    vi.stubEnv("GH_TOKEN", "ghp_PLANTEDinTheAppsLaunch");
    try {
      const found = await resolveShellEnv(options(shell));
      expect(found.env["HOME"]).toBe(tmpdir());
      expect(found.env["GH_TOKEN"]).toBeUndefined();
      expect(found.env["DISABLE_AUTO_UPDATE"]).toBe("true");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("answers nothing from a shell that never returns, and stops its group, SIGKILL past the grace", async () => {
    for (const ignoreTerm of [false, true]) {
      const { shell, sleeper } = hangingShell(ignoreTerm);
      const started = Date.now();
      expect(await resolveShellEnv(options(shell, 1_000))).toEqual({ env: {}, gh: null });
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(await gone(sleeper()), `ignoring SIGTERM: ${ignoreTerm}`).toBe(true);
    }
  });

  it("stops the shell and its group at once when its signal aborts — quit", async () => {
    const { shell, sleeper } = hangingShell(true);
    const quit = new AbortController();
    const answer = resolveShellEnv(options(shell, 60_000, quit.signal));
    // Long enough for the shell to have started its sleeper and written the pid.
    await delay(1_000);
    const started = Date.now();
    quit.abort();
    expect(await answer).toEqual({ env: {}, gh: null });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(await gone(sleeper())).toBe(true);
  });

  it("stops at quit a shell that timed out and is still inside its grace", async () => {
    const { shell, sleeper } = hangingShell(true);
    const quit = new AbortController();
    const answer = await resolveShellEnv({
      ...options(shell, 1_000, quit.signal),
      killGraceMs: 60_000,
    });
    expect(answer).toEqual({ env: {}, gh: null });
    quit.abort();
    expect(await gone(sleeper())).toBe(true);
  });

  it("answers nothing for a shell that is not there", async () => {
    expect(await resolveShellEnv(options("/nonexistent/shell"))).toEqual({ env: {}, gh: null });
  });
});

describe("findGh", () => {
  const shell = { env: {}, gh: "/Users/reader/.asdf/shims/gh" };
  const only = (path: string) => (candidate: string) => Promise.resolve(candidate === path);

  it("takes the shell's gh first, then the fixed list in order", async () => {
    const search = { shell, home: "/Users/reader", user: "reader" };
    expect(await findGh({ ...search, isExecutable: () => Promise.resolve(true) })).toBe(
      "/Users/reader/.asdf/shims/gh",
    );
    expect(await findGh({ ...search, isExecutable: only("/usr/local/bin/gh") })).toBe(
      "/usr/local/bin/gh",
    );
    expect(fixedGhPaths("/Users/reader", "reader")).toEqual([
      "/opt/homebrew/bin/gh",
      "/usr/local/bin/gh",
      "/opt/local/bin/gh",
      "/Users/reader/.nix-profile/bin/gh",
      "/etc/profiles/per-user/reader/bin/gh",
      "/run/current-system/sw/bin/gh",
      "/Users/reader/.local/bin/gh",
      "/Users/reader/bin/gh",
    ]);
  });
});
