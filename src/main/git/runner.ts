import { createProcessRunner } from "./process-runner";

// Spawn wrapper for the system git binary: argument arrays only (never a shell),
// explicit output cap, timeout, and child tracking so quit can terminate
// in-flight processes. Electron-free so the whole git layer is testable under
// plain node. How a child is stopped — the grace between SIGTERM and SIGKILL, and
// signalling a detached child's whole group — is `process-group.ts`'s, shared with
// the reader's `gh` (`github/gh/gh.ts`).
//
// **It runs git and nothing else.** The engine (`process-runner.ts`) takes the binary as an
// argument so its tests can drive it with `/bin/sh` and `/bin/sleep`; this file is the only
// product file allowed to import it (`never-submit.test.ts` holds that), and it passes `git`.
// The runner's arguments are free, so a runner that could be pointed at another program — as
// `createGitRunner({ gitBinary })` once could — would run that program with any flags at all,
// the reader's `gh` among them.

export type GitRunRequest = {
  cwd: string;
  args: readonly string[];
  /** Exit codes that still mean success — `git diff --no-index` exits 1 on differences. */
  okExitCodes?: readonly number[];
  maxOutputBytes?: number;
  timeoutMs?: number;
  /** Run git in a session of its own, with no controlling terminal — for the operations that
   * reach a remote (fetch, clone, a partial clone's lazy blob fetch). `GIT_TERMINAL_PROMPT=0`
   * (`hardenedGitEnv`) stops *git* asking for a password, but not ssh: ssh asks for a key's
   * passphrase or to trust a new host key by opening `/dev/tty` itself, and a child of an app
   * started from a terminal (`bun dev`, a binary exec'd by hand) inherits that terminal and
   * would sit waiting on it until the timeout. Without a controlling terminal ssh cannot ask,
   * so it fails at once with an answer the caller can map ("Permission denied", "Host key
   * verification failed"). Chosen over pinning `GIT_SSH_COMMAND="ssh -o BatchMode=yes"`,
   * which would override the reader's own `core.sshCommand` (a 1Password or Secretive agent
   * wrapper, say) and so break the very credentials the fetch is meant to use.
   *
   * Detached, git leads its own process group, so the timeout, a cancel and quit signal the
   * group rather than git alone: the ssh or `git-remote-https` it started would otherwise outlive it. */
  detached?: boolean;
  /** Stops the run when aborted — Review Pull Request…'s Cancel, for a fetch or clone that may
   * take minutes. The child (and, detached, its group) is stopped the way a timeout stops it —
   * SIGTERM, then SIGKILL after `KILL_GRACE_MS` — and the run answers `cancelled`; a signal
   * already aborted spawns nothing. Never pass one to an operation that must not stop halfway
   * (a checkout: `addDetachedWorktree` in `ops.ts`). */
  signal?: AbortSignal;
};

export type GitRunFailure =
  | { code: "gitMissing" }
  | { code: "cwdMissing"; cwd: string }
  | { code: "outputOverflow"; limitBytes: number }
  | { code: "timeout" }
  | { code: "cancelled" }
  | { code: "exited"; exitCode: number | null; stderr: string };

export type GitRunResult = { ok: true; stdout: string } | { ok: false; failure: GitRunFailure };

export type GitRunnerDefaults = {
  maxOutputBytes?: number;
  /** How long a timed-out or cancelled child has to exit on SIGTERM before it is SIGKILLed —
   * `KILL_GRACE_MS` (`process-group.ts`) unless a test wants to wait less. */
  killGraceMs?: number;
};

export type GitRunner = {
  run: (request: GitRunRequest) => Promise<GitRunResult>;
  /** Terminates every in-flight git child; wired to app quit. */
  terminateAll: () => void;
  /** The cap a per-request override would otherwise default to; callers that
   * concatenate multiple outputs enforce it on the combined size too. */
  maxOutputBytes: number;
};

// The constants live beside the engine that applies them; callers name them from here.
export { DEFAULT_MAX_OUTPUT_BYTES, DEFAULT_TIMEOUT_MS } from "./process-runner";

/** The binary every git run spawns, found on the PATH of the environment it runs with. */
const GIT_BINARY = "git";

export function createGitRunner(defaults: GitRunnerDefaults = {}): GitRunner {
  return createProcessRunner(GIT_BINARY, defaults);
}
