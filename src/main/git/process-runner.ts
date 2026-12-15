import type { ChildProcess, ChildProcessByStdio } from "node:child_process";
import { statSync } from "node:fs";
import type { Readable } from "node:stream";
import { MAX_PATCH_BYTES, hardenedGitEnv } from "../../shared/node/git-diff";
import { errnoCode } from "../../shared/errors";
import { KILL_GRACE_MS, killChild, terminateThenKill } from "../process-group";
import type { GitRunFailure, GitRunnerDefaults, GitRunOptions, GitRunResult } from "./runner";

export type Launch = (
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; detached: boolean },
) => ChildProcessByStdio<null, Readable, Readable>;

type ProcessRunner = {
  run: (options: GitRunOptions, args: readonly string[]) => Promise<GitRunResult>;
  terminateAll: () => void;
  maxOutputBytes: number;
};

export const DEFAULT_MAX_OUTPUT_BYTES = MAX_PATCH_BYTES;
export const DEFAULT_TIMEOUT_MS = 30_000;

const MAX_STDERR_BYTES = 64 * 1024;

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

type Child = ChildProcessByStdio<null, Readable, Readable>;

type Spawned = {
  child: Child;
  request: GitRunOptions;
  maxOutputBytes: number;
  killGraceMs: number;
  forget: () => void;
};

function exitResult(
  exitCode: number | null,
  okExitCodes: readonly number[],
  out: Output,
): GitRunResult {
  if (exitCode !== null && okExitCodes.includes(exitCode)) {
    return { ok: true, stdout: Buffer.concat(out.stdout).toString("utf8") };
  }
  return {
    ok: false,
    failure: { code: "exited", exitCode, stderr: Buffer.concat(out.stderr).toString("utf8") },
  };
}

type Output = { stdout: Buffer[]; stderr: Buffer[]; stdoutBytes: number; stderrBytes: number };

function watchChild(spawned: Spawned, resolve: (result: GitRunResult) => void): void {
  const { child, request, maxOutputBytes, killGraceMs } = spawned;
  const kill = (signal: NodeJS.Signals): void =>
    killChild(child, signal, request.detached === true);
  const out: Output = { stdout: [], stderr: [], stdoutBytes: 0, stderrBytes: 0 };
  let killFailure: GitRunFailure | null = null;
  let settled = false;
  let cancelGrace: (() => void) | undefined;

  const settle = (result: GitRunResult): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    cancelGrace?.();
    request.signal?.removeEventListener("abort", onAbort);
    spawned.forget();
    resolve(result);
  };

  const stop = (cause: GitRunFailure): void => {
    if (killFailure !== null) return;
    killFailure = cause;
    cancelGrace = terminateThenKill(kill, killGraceMs);
  };

  const timer = setTimeout(
    () => stop({ code: "timeout" }),
    request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  const onAbort = (): void => stop({ code: "cancelled" });
  request.signal?.addEventListener("abort", onAbort, { once: true });

  child.stdout.on("data", (chunk: Buffer) => {
    out.stdoutBytes += chunk.length;
    if (out.stdoutBytes <= maxOutputBytes) {
      out.stdout.push(chunk);
    } else if (killFailure === null) {
      killFailure = { code: "outputOverflow", limitBytes: maxOutputBytes };
      kill("SIGKILL");
    }
  });

  child.stderr.on("data", (chunk: Buffer) => {
    if (out.stderrBytes >= MAX_STDERR_BYTES) return;
    out.stderrBytes += chunk.length;
    out.stderr.push(chunk);
  });

  child.on("error", (error: NodeJS.ErrnoException) => {
    settle({
      ok: false,
      failure:
        errnoCode(error) === "ENOENT"
          ? { code: "gitMissing" }
          : { code: "exited", exitCode: null, stderr: String(error) },
    });
  });

  child.on("close", (exitCode) => {
    settle(
      killFailure === null
        ? exitResult(exitCode, request.okExitCodes ?? [0], out)
        : { ok: false, failure: killFailure },
    );
  });
}

export function createProcessRunner(
  launch: Launch,
  defaults: GitRunnerDefaults = {},
): ProcessRunner {
  const defaultMaxOutputBytes = defaults.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const killGraceMs = defaults.killGraceMs ?? KILL_GRACE_MS;
  const children = new Map<ChildProcess, boolean>();

  function run(request: GitRunOptions, args: readonly string[]): Promise<GitRunResult> {
    if (!isDirectory(request.cwd)) {
      return Promise.resolve({ ok: false, failure: { code: "cwdMissing", cwd: request.cwd } });
    }
    if (request.signal?.aborted === true) {
      return Promise.resolve({ ok: false, failure: { code: "cancelled" } });
    }
    const env = hardenedGitEnv(process.env);
    return new Promise((resolve) => {
      let child: Child;
      try {
        child = launch(args, { cwd: request.cwd, env, detached: request.detached === true });
      } catch (error) {
        console.error("git spawn threw synchronously:", error);
        resolve({ ok: false, failure: { code: "cwdMissing", cwd: request.cwd } });
        return;
      }
      children.set(child, request.detached === true);
      watchChild(
        {
          child,
          request,
          maxOutputBytes: request.maxOutputBytes ?? defaultMaxOutputBytes,
          killGraceMs,
          forget: () => children.delete(child),
        },
        resolve,
      );
    });
  }

  function terminateAll(): void {
    for (const [child, group] of children) {
      killChild(child, "SIGTERM", group);
    }
    children.clear();
  }

  return { run, terminateAll, maxOutputBytes: defaultMaxOutputBytes };
}
