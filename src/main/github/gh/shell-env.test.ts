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

const options = (shell: string, timeoutMs?: number) => ({
  shell,
  home: tmpdir(),
  user: "reader",
  tmpdir: tmpdir(),
  ...(timeoutMs === undefined ? {} : { timeoutMs }),
});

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

  it("answers nothing from a shell that never returns, and kills its group", async () => {
    const pidFile = join(tmpdir(), `rvw-shell-pid-${process.pid}-${Date.now()}`);
    const shell = fakeShell(`/bin/sleep 600 &\necho $! > '${pidFile}'\nwait`);
    const started = Date.now();
    expect(await resolveShellEnv(options(shell, 1_000))).toEqual({ env: {}, gh: null });
    expect(Date.now() - started).toBeLessThan(10_000);
    const sleeper = Number(readFileSync(pidFile, "utf8").trim());
    rmSync(pidFile, { force: true });
    const until = Date.now() + 5_000;
    while (isAlive(sleeper) && Date.now() < until) {
      await delay(50);
    }
    expect(isAlive(sleeper)).toBe(false);
  });

  it("answers nothing for a shell that is not there", async () => {
    expect(await resolveShellEnv(options("/nonexistent/shell"))).toEqual({ env: {}, gh: null });
  });
});

describe("findGh", () => {
  const shell = { env: {}, gh: "/Users/reader/.asdf/shims/gh" };
  const only = (path: string) => (candidate: string) => Promise.resolve(candidate === path);

  it("takes the setting's path when it is an executable, and nothing else when it is not", async () => {
    const search = { override: "/custom/gh", shell, home: "/Users/reader", user: "reader" };
    expect(await findGh({ ...search, isExecutable: only("/custom/gh") })).toBe("/custom/gh");
    expect(await findGh({ ...search, isExecutable: only("/opt/homebrew/bin/gh") })).toBeNull();
    expect(
      await findGh({
        ...search,
        override: "relative/gh",
        isExecutable: () => Promise.resolve(true),
      }),
    ).toBeNull();
  });

  it("takes the shell's gh first, then the fixed list in order", async () => {
    const search = { override: "", shell, home: "/Users/reader", user: "reader" };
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
