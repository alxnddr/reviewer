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

export type ProcessRunner = {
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

export function createProcessRunner(
  launch: Launch,
  defaults: GitRunnerDefaults = {},
): ProcessRunner {
  const defaultMaxOutputBytes = defaults.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const killGraceMs = defaults.killGraceMs ?? KILL_GRACE_MS;
  const children = new Map<ChildProcess, boolean>();

  function run(request: GitRunOptions, args: readonly string[]): Promise<GitRunResult> {
    const maxOutputBytes = request.maxOutputBytes ?? defaultMaxOutputBytes;
    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const okExitCodes = request.okExitCodes ?? [0];

    if (!isDirectory(request.cwd)) {
      return Promise.resolve({ ok: false, failure: { code: "cwdMissing", cwd: request.cwd } });
    }
    if (request.signal?.aborted === true) {
      return Promise.resolve({ ok: false, failure: { code: "cancelled" } });
    }

    const env = hardenedGitEnv(process.env);

    return new Promise((resolve) => {
      let child: ChildProcessByStdio<null, Readable, Readable>;
      try {
        child = launch(args, { cwd: request.cwd, env, detached: request.detached === true });
      } catch (error) {
        console.error("git spawn threw synchronously:", error);
        resolve({ ok: false, failure: { code: "cwdMissing", cwd: request.cwd } });
        return;
      }
      children.set(child, request.detached === true);
      const kill = (signal: NodeJS.Signals): void =>
        killChild(child, signal, request.detached === true);

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let killFailure: GitRunFailure | null = null;
      let settled = false;

      let cancelGrace: (() => void) | undefined;

      const settle = (result: GitRunResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cancelGrace?.();
        request.signal?.removeEventListener("abort", onAbort);
        children.delete(child);
        resolve(result);
      };

      const stop = (cause: GitRunFailure): void => {
        if (killFailure !== null) return;
        killFailure = cause;
        cancelGrace = terminateThenKill(kill, killGraceMs);
      };

      const timer = setTimeout(() => stop({ code: "timeout" }), timeoutMs);

      const onAbort = (): void => stop({ code: "cancelled" });
      request.signal?.addEventListener("abort", onAbort, { once: true });

      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > maxOutputBytes) {
          if (killFailure === null) {
            killFailure = { code: "outputOverflow", limitBytes: maxOutputBytes };
            kill("SIGKILL");
          }
          return;
        }
        stdoutChunks.push(chunk);
      });

      child.stderr.on("data", (chunk: Buffer) => {
        if (stderrBytes >= MAX_STDERR_BYTES) return;
        stderrBytes += chunk.length;
        stderrChunks.push(chunk);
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
        if (killFailure !== null) {
          settle({ ok: false, failure: killFailure });
          return;
        }
        if (exitCode !== null && okExitCodes.includes(exitCode)) {
          settle({ ok: true, stdout: Buffer.concat(stdoutChunks).toString("utf8") });
          return;
        }
        settle({
          ok: false,
          failure: {
            code: "exited",
            exitCode,
            stderr: Buffer.concat(stderrChunks).toString("utf8"),
          },
        });
      });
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
