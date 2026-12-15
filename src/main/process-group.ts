import type { ChildProcess } from "node:child_process";

export const KILL_GRACE_MS = 3_000;

export function killChild(child: ChildProcess, signal: NodeJS.Signals, group: boolean): void {
  if (group && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {}
  }
  child.kill(signal);
}

export function terminateThenKill(
  kill: (signal: NodeJS.Signals) => void,
  graceMs: number,
): () => void {
  // SIGTERM first: git removes half-made worktrees, clone dirs and lock files on SIGTERM, not SIGKILL.
  kill("SIGTERM");
  const grace = setTimeout(() => kill("SIGKILL"), graceMs);
  return () => clearTimeout(grace);
}
