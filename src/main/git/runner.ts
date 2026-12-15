import { spawn } from "node:child_process";
import { DIFF_CONFIG, gitArgv, type GitInvocation } from "../../shared/node/git-diff";
import { createProcessRunner } from "./process-runner";

export type GitRunOptions = {
  cwd: string;
  okExitCodes?: readonly number[];
  maxOutputBytes?: number;
  timeoutMs?: number;
  detached?: boolean;
  signal?: AbortSignal;
};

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

export const UNTRUSTED_TREE_CONFIG = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "submodule.recurse=false",
] as const;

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
  killGraceMs?: number;
};

export type GitRunner = {
  run: (request: GitRunRequest) => Promise<GitRunResult>;
  terminateAll: () => void;
  maxOutputBytes: number;
};

export { DEFAULT_MAX_OUTPUT_BYTES, DEFAULT_TIMEOUT_MS } from "./process-runner";

const GIT_BINARY = "git";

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
        return Promise.reject(new Error(`git ${request.subcommand} is not a command main runs`));
      }
      return engine.run(request, gitArgv(request));
    },
    terminateAll: engine.terminateAll,
    maxOutputBytes: engine.maxOutputBytes,
  };
}
