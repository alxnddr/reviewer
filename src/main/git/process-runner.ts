import type { ChildProcess, ChildProcessByStdio } from "node:child_process";
import { statSync } from "node:fs";
import type { Readable } from "node:stream";
import { MAX_PATCH_BYTES, hardenedGitEnv } from "../../shared/node/git-diff";
import { errnoCode } from "../../shared/errors";
import { KILL_GRACE_MS, killChild, terminateThenKill } from "../process-group";
import type { GitRunFailure, GitRunnerDefaults, GitRunOptions, GitRunResult } from "./runner";

// The git runner's engine (`runner.ts` says what it promises), with no program of its own: it is
// handed a `Launch`, which starts the child. That is the only reason this is its own file. The
// runner's tests drive the engine with `/bin/sh` and `/bin/sleep` to prove the timeout, the grace
// and the group kill, and they do it by handing in a launcher that spawns those — a seam product
// code cannot use, because a launcher is a call to `child_process`, and `never-submit.test.ts`
// holds every file that imports it to the exact spawns it makes (`runner.ts`'s is `git`). There
// is nothing here for a file to point at gh: this module spawns nothing, so it imports
// `child_process` for its types alone.

/** Starts one child with the argv and the options the engine chose; the program is the
 * launcher's own. stdin is closed and stdout and stderr are piped. */
export type Launch = (
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; detached: boolean },
) => ChildProcessByStdio<null, Readable, Readable>;

/** What the engine gives back: the runner's surface, with the argv apart from the options. */
export type ProcessRunner = {
  run: (options: GitRunOptions, args: readonly string[]) => Promise<GitRunResult>;
  terminateAll: () => void;
  maxOutputBytes: number;
};

/** The shared review-patch ceiling: the typed overflow failure tells the user to narrow the
 * selection instead of silently truncating. Re-exported by `runner.ts` so a runner's callers name
 * a runner constant, while the value stays single-sourced with the CLI's capture. */
export const DEFAULT_MAX_OUTPUT_BYTES = MAX_PATCH_BYTES;
export const DEFAULT_TIMEOUT_MS = 30_000;

/** stderr is only ever logged in main, never sent to the renderer — a small window
 * onto the failure is enough. */
const MAX_STDERR_BYTES = 64 * 1024;

/** Symlinks are followed on purpose — a link to a work tree is a usable cwd. */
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
  /** Every in-flight child, with whether it leads its own process group (`detached`). */
  const children = new Map<ChildProcess, boolean>();

  function run(request: GitRunOptions, args: readonly string[]): Promise<GitRunResult> {
    const maxOutputBytes = request.maxOutputBytes ?? defaultMaxOutputBytes;
    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const okExitCodes = request.okExitCodes ?? [0];

    // A vanished cwd also surfaces as spawn ENOENT; without this check a deleted
    // repo would be misdiagnosed as a missing git binary. A path that exists but
    // is not a directory is refused by the same gate: spawn rejects it with a
    // *synchronous* throw (ENOTDIR), which would escape the promise contract.
    if (!isDirectory(request.cwd)) {
      return Promise.resolve({ ok: false, failure: { code: "cwdMissing", cwd: request.cwd } });
    }
    if (request.signal?.aborted === true) {
      return Promise.resolve({ ok: false, failure: { code: "cancelled" } });
    }

    // Hardened by `hardenedGitEnv` (src/shared/node/git-diff.ts) — the same posture the
    // CLI's spawnSync adapter uses, so the two spawn styles cannot drift on prompts,
    // optional locks, or locale (LC_ALL=C; the failure mapping in ops.ts pattern-matches
    // its English stderr). The GIT_* repo overrides it strips must not leak in: they would
    // silently redirect every operation to a different repository than the validated cwd.
    const env = hardenedGitEnv(process.env);

    return new Promise((resolve) => {
      // The stdio triple above: no stdin, piped stdout/stderr.
      let child: ChildProcessByStdio<null, Readable, Readable>;
      try {
        child = launch(args, { cwd: request.cwd, env, detached: request.detached === true });
      } catch (error) {
        // The directory gate above covers the known synchronous throw; this keeps
        // the "resolves, never rejects" contract if the cwd changes underneath it.
        // Logged rather than swallowed: the gate already ruled out every cause we
        // know of, so anything landing here is worth seeing in the main-process log.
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
      // Set by the timeout/overflow kill paths so `close` reports the real cause,
      // not the kill's exit code.
      let killFailure: GitRunFailure | null = null;
      let settled = false;

      /** Calls off the SIGKILL a stop scheduled, once the child has exited inside the grace. */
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

      /** A timeout or a cancel: SIGTERM, so git can clean up (`KILL_GRACE_MS` says what it
       * cleans), then SIGKILL if it has not exited by the end of the grace. */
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
        // Spawn ENOENT here is the git binary itself: a vanished or non-directory cwd was
        // already refused above, so this is the one remaining way to get it.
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
