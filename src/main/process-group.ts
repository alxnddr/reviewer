import type { ChildProcess } from "node:child_process";

// How main stops a child it spawned: git (`git/process-runner.ts`), the reader's `gh`
// (`github/gh/gh.ts`), the login shell that finds it (`github/gh/shell-env.ts`) and `ssh -G`
// (`pull-request/ssh.ts`) stop the same way, so the rule lives once. Each is tracked and stopped
// at quit. A child that reaches the network or runs the reader's configuration is spawned
// `detached` and leads its own process group, and the group is what gets the signal: git's ssh or
// `git-remote-https`, the `/usr/bin/security` or `gh send-telemetry` a `gh` starts, and whatever a
// shell's rc file or an ssh `Match exec` starts would otherwise outlive it.
//
// The reader's command (`agent-command/runner.ts`) is the exception at quit: it is `detached` and
// `unref`ed with its output in files, and nothing signals it when Reviewer quits, because its job
// is to start an agent that outlives Reviewer. Its Stop is the reader's and follows the grace rule
// below; its first-word check is a probe like the others, and is stopped at quit.

/** The grace between SIGTERM and SIGKILL for a timeout or a cancel. git cleans up after itself
 * on SIGTERM — `worktree add` deletes the half-written worktree and its registration, `clone`
 * deletes the directory it was writing, a fetch releases its `.lock` files — and does none of
 * that on SIGKILL, which is what left a truncated worktree registered `locked initializing`,
 * a clone directory every retry then refused, and lock files in the reader's repository. A few
 * seconds is plenty for that cleanup, and short enough that a child ignoring the signal still
 * goes. An output cap still kills at once: it only ever stops a read. */
export const KILL_GRACE_MS = 3_000;

/** Signals a child — and, for one spawned `detached`, its whole process group (a negative
 * pid), so whatever it started goes down with it. Falls back to the child alone when the group
 * cannot be signalled (it has already exited). */
export function killChild(child: ChildProcess, signal: NodeJS.Signals, group: boolean): void {
  if (group && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // ESRCH: the group is gone; the plain kill below is then a harmless no-op.
    }
  }
  child.kill(signal);
}

/** A timeout or a cancel: SIGTERM now, so the child can clean up, then SIGKILL once `graceMs`
 * has passed. Answers the function that calls the SIGKILL off — for when the child has exited
 * inside the grace, so a later SIGKILL cannot reach a process that has since taken its pid. */
export function terminateThenKill(
  kill: (signal: NodeJS.Signals) => void,
  graceMs: number,
): () => void {
  kill("SIGTERM");
  const grace = setTimeout(() => kill("SIGKILL"), graceMs);
  return () => clearTimeout(grace);
}
