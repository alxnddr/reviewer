import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { StricliProcess } from "@stricli/core";
import { afterAll, describe, expect, it } from "vitest";
import { outPathFor } from "./commands/emit";
import {
  buildContext,
  EXIT_CANNOT_RUN,
  outputErrorExitCode,
  readStdinUnlessIdle,
  STDIN_PEEK_MS,
  type Fd0,
} from "./context";
import { runCli, testContext } from "./fixtures";

// The process seams, proven one at a time and without a repo. Everything here used to require
// either mutating the real process (`chdir`, a redefined `isTTY`, a redefined `platform`, an
// assigned `process.env.RVW_HOME`) or standing up a git fixture in a temp dir for an assertion
// that was never about git: which directory a defaulted range is resolved from, where an
// `--out`-less artifact lands, which platform the launcher branches on, and how a text on fd 0 is
// read. They are context fields now, so each is a run given the value it is about.
//
// The suites that *are* about git keep their fixtures: `emit.test.ts` and `live-range.test.ts`
// still build real repos, because a captured patch and a resolved fork point cannot be faked.

const roots: string[] = [];

/** A directory that does not exist, under a name no repo will ever have — so a run given it as
 * its cwd fails with git naming *that path*, which is the assertion: the range was resolved
 * from the context's cwd and not from the one this test process happens to be in (which is this
 * checkout, itself a repo that would have resolved). */
const NOWHERE = join(tmpdir(), "rvw-context-not-a-repo-93e1");

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("buildContext", () => {
  it("reports the real process, so what the tests inject is what the entrypoint supplies", () => {
    // The one place the seams are read for real. If a field here drifted from its global — a
    // `cwd` captured from somewhere else, a `home` read out of `$HOME` — every suite below
    // would keep passing while the shipped CLI resolved against something else entirely.
    const context = buildContext(process);
    expect(context.cwd).toBe(process.cwd());
    expect(context.env).toBe(process.env);
    expect(context.platform).toBe(process.platform);
    expect(context.home).toBe(homedir());
    expect(context.process.stdout).toBe(process.stdout);
    expect(context.process.stderr).toBe(process.stderr);
    // `null`, not the real `process.exitCode`: Stricli fills it with `??=` and the entrypoint
    // reads it back.
    expect(context.process.exitCode).toBe(null);
  });

  it("asks the process it is given whether fd 0 is a terminal, and threads every field off it", () => {
    // The real adapter's terminal decision, made on a stub process that declares a terminal
    // without redefining `isTTY` on the process this worker shares. A terminal answer stops
    // before any read of fd 0, so this test never reads the worker's own stdin. The loop that
    // reads a pipe is proven below on an injected fd 0.
    const stub = {
      stdout: process.stdout,
      stderr: process.stderr,
      cwd: () => "/work/repo",
      env: { RVW_HOME: "/elsewhere/rvw" },
      platform: "linux",
      stdin: { isTTY: true },
    };
    const context = buildContext(stub as unknown as NodeJS.Process);

    expect(context.readStdinUnlessIdle()).toEqual({ ok: false, reason: "tty" });
    // A stub rather than the real process for the rest too, so a field filled from the ambient
    // process while the others come from the argument would show.
    expect(context.cwd).toBe("/work/repo");
    expect(context.env).toEqual({ RVW_HOME: "/elsewhere/rvw" });
    expect(context.platform).toBe("linux");
  });
});

describe("reading fd 0", () => {
  /** An fd 0 that answers each `read` with the next of `answers` — bytes, end of input, or a
   * thrown errno — and records every call, so a test sees what was asked of it and in what
   * order. Running past the script is a failure of the loop, not of the test. */
  function scripted(
    answers: readonly (string | Uint8Array | null | NodeJS.ErrnoException)[],
    terminal = false,
  ) {
    const calls: string[] = [];
    let next = 0;
    const fd0: Fd0 = {
      isTerminal: () => {
        calls.push("isTerminal");
        return terminal;
      },
      read: (buffer) => {
        calls.push("read");
        const answer = answers[next];
        next += 1;
        if (answer === undefined) {
          throw new Error("read past the end of the script");
        }
        if (answer === null) {
          return 0;
        }
        if (answer instanceof Error) {
          throw answer;
        }
        const bytes = typeof answer === "string" ? Buffer.from(answer, "utf8") : answer;
        buffer.set(bytes);
        return bytes.length;
      },
      pause: () => {
        calls.push("pause");
      },
    };
    return { fd0, calls };
  }

  function errno(code: string): NodeJS.ErrnoException {
    return Object.assign(new Error(`${code}: from the script, read`), { code });
  }

  describe("reading a text that must not be waited for (rvw add)", () => {
    function clock(calls: readonly string[], step: number): () => number {
      return () => calls.filter((call) => call === "pause").length * step;
    }

    it("is silent once the deadline passes with nothing on an open stdin, so it never hangs", () => {
      const silent = Array.from({ length: STDIN_PEEK_MS + 2 }, () => errno("EAGAIN"));
      const { fd0, calls } = scripted(silent);
      expect(readStdinUnlessIdle(fd0, clock(calls, 1))).toEqual({ ok: false, reason: "silent" });
      expect(calls.filter((call) => call === "pause")).toHaveLength(STDIN_PEEK_MS);
    });

    it("once a first byte came, reads to the end through a writer's pauses past the deadline", () => {
      const pauses = Array.from({ length: STDIN_PEEK_MS * 2 }, () => errno("EAGAIN"));
      const { fd0, calls } = scripted([errno("EAGAIN"), "body ", ...pauses, "and the rest", null]);
      expect(readStdinUnlessIdle(fd0, clock(calls, 1))).toEqual({
        ok: true,
        bytes: "body and the rest",
      });
    });

    it("decodes a character split across the first read and the next whole", () => {
      const bytes = new TextEncoder().encode("café");
      const { fd0 } = scripted([bytes.subarray(0, 4), bytes.subarray(4), null]);
      expect(readStdinUnlessIdle(fd0, () => 0)).toEqual({ ok: true, bytes: "café" });
    });

    it("reads an empty stdin as no bytes, never reads a terminal, and fails in the error's words", () => {
      expect(readStdinUnlessIdle(scripted([null]).fd0, () => 0)).toEqual({ ok: true, bytes: "" });
      const terminal = scripted([], true);
      expect(readStdinUnlessIdle(terminal.fd0, () => 0)).toEqual({ ok: false, reason: "tty" });
      expect(terminal.calls).toEqual(["isTerminal"]);
      expect(readStdinUnlessIdle(scripted([errno("EIO")]).fd0, () => 0)).toEqual({
        ok: false,
        reason: "failed",
        message: "EIO: from the script, read",
      });
    });
  });
});

describe("the cwd a range defaults from", () => {
  it("resolves the repo from the context's cwd, not the process's", async () => {
    const result = await runCli(["diff"], { cwd: NOWHERE });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(NOWHERE);
  });

  it("prefers an explicit --repo over it, so the cwd is only ever the default", async () => {
    const result = await runCli(["diff", "--repo", NOWHERE], { cwd: tmpdir() });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(NOWHERE);
  });
});

describe("where an --out-less artifact lands", () => {
  const range = {
    repoPath: "/work/repo",
    base: "main",
    head: "feature",
    headSha: "a".repeat(40),
    baseSha: "b".repeat(40),
    baseFrom: null,
  };

  it("hangs the default under the context's home, never the developer's", () => {
    const context = testContext({} as StricliProcess, { env: {}, home: "/home/agent" });
    expect(outPathFor(context, undefined, range, 1700000000000, "folder")).toBe(
      "/home/agent/.rvw/reviews/repo-main-feature-1700000000000.reviewer",
    );
  });

  it("honors $RVW_HOME from the context's environment", () => {
    const context = testContext({} as StricliProcess, {
      env: { RVW_HOME: "/elsewhere/rvw" },
      home: "/home/agent",
    });
    expect(outPathFor(context, undefined, range, 1, "zip")).toBe(
      "/elsewhere/rvw/reviews/repo-main-feature-1.reviewer.zip",
    );
  });

  it("resolves a given --out against the context's cwd, because the launcher needs it absolute", () => {
    const context = testContext({} as StricliProcess, { cwd: "/work/repo", home: "/home/agent" });
    expect(outPathFor(context, "change.reviewer", range, 1, "folder")).toBe(
      "/work/repo/change.reviewer",
    );
    expect(outPathFor(context, "/tmp/change.reviewer.zip", range, 1, "zip")).toBe(
      "/tmp/change.reviewer.zip",
    );
  });
});

describe("the platform the launcher branches on", () => {
  it("declines on a platform Reviewer does not ship for, and says how to open it by hand", async () => {
    // A real artifact path (`open` stats it before launching) but no repo: what is under test is
    // the branch, and on darwin this same run would have spawned `/usr/bin/open`.
    const artifact = join(tempRoot("rvw-context-open-"), "change.reviewer.zip");
    writeFileSync(artifact, "");

    const result = await runCli(["open", artifact], { platform: "linux" });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("linux");
    expect(result.stderr).toContain("File → Open");
  });

  it("reports it as a cannot-run envelope for a --json caller", async () => {
    const artifact = join(tempRoot("rvw-context-open-json-"), "change.reviewer.zip");
    writeFileSync(artifact, "");

    const result = await runCli(["open", artifact, "--json"], { platform: "linux" });
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "notInstalled" },
    });
    expect(result.stderr).toBe("");
  });

  it("proves a --repo is a work tree before launching, even where there is nothing to launch", async () => {
    const root = tempRoot("rvw-context-open-repo-");
    const artifact = join(root, "change.reviewer.zip");
    writeFileSync(artifact, "");

    const result = await runCli(["open", artifact, "--repo", root, "--json"], {
      platform: "linux",
    });
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: "gitFailed" } });
  });
});

describe("a failed write to stdout or stderr", () => {
  function errno(code: string): Error {
    return Object.assign(new Error(code), { code });
  }

  it("leaves the command's exit code alone when the reader went away (EPIPE)", () => {
    expect(outputErrorExitCode(errno("EPIPE"))).toBeNull();
  });

  it("is a cannot-run for any other lost output", () => {
    expect(outputErrorExitCode(errno("EIO"))).toBe(EXIT_CANNOT_RUN);
    expect(outputErrorExitCode(new Error("no code"))).toBe(EXIT_CANNOT_RUN);
  });
});
