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
// quit is SIGKILL, since nothing waits for it.

export type SshRunner = {
  run: SshRun;
  /** Stops every ssh in flight, and what it started; wired to quit. */
  terminateAll: () => void;
};

export function createSshRunner(
  env: NodeJS.ProcessEnv,
  options: { timeoutMs?: number; killGraceMs?: number } = {},
): SshRunner {
  const running = new Set<ChildProcess>();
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
      running.add(child);
      const kill = (signal: NodeJS.Signals): void => killChild(child, signal, true);
      const chunks: Buffer[] = [];
      let bytes = 0;
      let failed = false;
      let cancelGrace: (() => void) | undefined;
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
        running.delete(child);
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
      for (const child of running) {
        killChild(child, "SIGKILL", true);
      }
      running.clear();
    },
  };
}
