import { spawn } from "node:child_process";
import { DIFF_CONFIG, gitArgv, type GitInvocation } from "../../shared/node/git-diff";
import { createProcessRunner } from "./process-runner";

// Spawn wrapper for the system git binary: argument arrays only (never a shell),
// explicit output cap, timeout, and child tracking so quit can terminate
// in-flight processes. Electron-free so the whole git layer is testable under
// plain node. How a child is stopped — the grace between SIGTERM and SIGKILL, and
// signalling a detached child's whole group — is `process-group.ts`'s, shared with
// the reader's `gh` (`github/gh/gh.ts`).
//
// **It runs git and nothing else, and only the git commands named here.** The engine
// (`process-runner.ts`) has no program at all: it is handed a launcher, and this file's is the
// one `spawn` of `GIT_BINARY` in it, so no caller of the runner can name another program — its
// tests hand the engine a launcher of their own (`/bin/sh`, `/bin/sleep`), which product code
// could only build by importing `child_process`, and `never-submit.test.ts` holds every file that
// does to the spawns it makes. A request names its subcommand from `GIT_SUBCOMMANDS` and its `-c`
// options from the two presets below, by type and again here at runtime (a value typed `any` —
// a `JSON.parse` — satisfies any type), because git's arguments are otherwise free: a runner
// that could be asked for `credential fill` would print the reader's stored GitHub credential —
// `gh`'s own token, after `gh auth setup-git` — and one that took any `-c` could be told to run
// a program (`alias.x=!…`, `core.sshCommand`).

/** How one git run goes, whatever it asks git for. */
export type GitRunOptions = {
  cwd: string;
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

/** The git subcommands main runs: the reads behind the picker, the log and the diff, and Review
 * Pull Request…'s fetch, clone, refs and worktrees. A new one is a compile error at its call
 * until it is added here, and a test failure until `never-submit.test.ts`'s copy names it with
 * its reason. */
export const GIT_SUBCOMMANDS = [
  "branch",
  "clone",
  "config",
  "diff",
  "fetch",
  "for-each-ref",
  "hash-object",
  "log",
  "ls-files",
  "merge-base",
  "remote",
  "rev-list",
  "rev-parse",
  "show",
  "status",
  "switch",
  "symbolic-ref",
  "update-ref",
  "worktree",
] as const;
export type GitSubcommand = (typeof GIT_SUBCOMMANDS)[number];

/** The `-c` pins every Review Pull Request… operation runs under — see the section header of
 * `ops.ts`'s "Remotes, fetches and worktrees". */
export const UNTRUSTED_TREE_CONFIG = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "submodule.recurse=false",
] as const;

/** The only `-c` sets a git run may carry: the diff's byte-stable wire format, and the untrusted
 * tree's pins. */
export type GitConfigPreset = typeof DIFF_CONFIG | typeof UNTRUSTED_TREE_CONFIG;

export type GitRunRequest = GitRunOptions & GitInvocation<GitSubcommand, GitConfigPreset>;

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

/** Whether a request is one main may hand git, checked on the value rather than its type. */
function admitted(request: GitRunRequest): boolean {
  const subcommands: readonly string[] = GIT_SUBCOMMANDS;
  return (
    subcommands.includes(request.subcommand) &&
    (request.config === undefined ||
      request.config === DIFF_CONFIG ||
      request.config === UNTRUSTED_TREE_CONFIG)
  );
}

export function createGitRunner(defaults: GitRunnerDefaults = {}): GitRunner {
  const engine = createProcessRunner(
    (args, { cwd, env, detached }) =>
      spawn(GIT_BINARY, [...args], { cwd, env, detached, stdio: ["ignore", "pipe", "pipe"] }),
    defaults,
  );
  return {
    run: (request) => {
      if (!admitted(request)) {
        // Unreachable through the types: like `assertNever`, a refusal here is a bug to see,
        // not a failure to show the reader.
        return Promise.reject(new Error(`git ${request.subcommand} is not a command main runs`));
      }
      return engine.run(request, gitArgv(request));
    },
    terminateAll: engine.terminateAll,
    maxOutputBytes: engine.maxOutputBytes,
  };
}
