import { spawn, type ChildProcess } from "node:child_process";
import {
  SSH_BINARY,
  SSH_MAX_OUTPUT_BYTES,
  SSH_TIMEOUT_MS,
  sshConfigArgv,
  type SshRun,
} from "../../shared/node/ssh-host";
import { KILL_GRACE_MS, killChild, terminateThenKill } from "../process-group";

// `ssh -G`, as main runs it for Review Pull Request…'s locate (`shared/node/ssh-host.ts` says what
// is asked and why). Asynchronously, because main must not block its event loop on a child; in a
// process group of its own, because the reader's ssh configuration can run commands while it
// prints (`Match exec`) and a timeout that stopped ssh alone would leave them running; and
// tracked, so quit stops whatever is still running — the rule every child main starts keeps
// (`process-group.ts`). A timeout is SIGTERM to the group, then SIGKILL after `KILL_GRACE_MS`;
// quit is SIGKILL, since nothing waits for it. A run stopped at quit answers nothing, like a
// timed-out one, even when ssh had already exited: its `close` can still be queued behind the
// quit, and the signal then reaches a process that is gone and changes nothing — so the stop is
// recorded on the run, not left to the exit code.

export type SshRunner = {
  run: SshRun;
  /** Stops every ssh in flight, and what it started; wired to quit. */
  terminateAll: () => void;
};

export function createSshRunner(
  env: NodeJS.ProcessEnv,
  options: { timeoutMs?: number; killGraceMs?: number } = {},
): SshRunner {
  /** Each in-flight run's quit: records the stop, then kills. */
  const running = new Set<() => void>();
  const run: SshRun = (host) =>
    new Promise((resolve) => {
      const argv = sshConfigArgv(host);
      if (argv === null) {
        resolve(null);
        return;
      }
      let child: ChildProcess;
      try {
        child = spawn(SSH_BINARY, [...argv], {
          env,
          stdio: ["ignore", "pipe", "ignore"],
          detached: true,
        });
      } catch {
        resolve(null);
        return;
      }
      const kill = (signal: NodeJS.Signals): void => killChild(child, signal, true);
      const chunks: Buffer[] = [];
      let bytes = 0;
      let failed = false;
      let cancelGrace: (() => void) | undefined;
      const quit = (): void => {
        failed = true;
        kill("SIGKILL");
      };
      running.add(quit);
      const stop = (): void => {
        if (!failed) {
          failed = true;
          cancelGrace = terminateThenKill(kill, options.killGraceMs ?? KILL_GRACE_MS);
        }
      };
      const timer = setTimeout(stop, options.timeoutMs ?? SSH_TIMEOUT_MS);
      child.stdout?.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > SSH_MAX_OUTPUT_BYTES) {
          stop();
          return;
        }
        chunks.push(chunk);
      });
      const settle = (stdout: string | null): void => {
        clearTimeout(timer);
        cancelGrace?.();
        running.delete(quit);
        resolve(stdout);
      };
      child.on("error", () => settle(null));
      child.on("close", (code) => {
        settle(!failed && code === 0 ? Buffer.concat(chunks).toString("utf8") : null);
      });
    });
  return {
    run,
    terminateAll: () => {
      for (const quit of running) {
        quit();
      }
      running.clear();
    },
  };
}
