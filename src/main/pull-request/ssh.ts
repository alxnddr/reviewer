import { spawn, type ChildProcess } from "node:child_process";
import {
  SSH_BINARY,
  SSH_MAX_OUTPUT_BYTES,
  SSH_TIMEOUT_MS,
  sshConfigArgv,
  type SshRun,
} from "../../shared/node/ssh-host";
import { KILL_GRACE_MS, killChild, terminateThenKill } from "../process-group";

export type SshRunner = {
  run: SshRun;
  terminateAll: () => void;
};

export function createSshRunner(
  env: NodeJS.ProcessEnv,
  options: { timeoutMs?: number; killGraceMs?: number } = {},
): SshRunner {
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
