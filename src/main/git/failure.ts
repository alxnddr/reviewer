import { assertNever } from "../../shared/assert";
import type { GitFailure, GitResult } from "../../shared/git";
import { redactUrlCredentials } from "../../shared/pull-request";
import { withoutUnshowable } from "../../shared/unshowable";
import type { GitRunFailure, GitRunner, GitRunRequest } from "./runner";

const REMOTE_DETAIL_MAX = 300;

const NOT_A_REPO = /not a git repository|must be run in a work tree/iu;

const REMOTE_FAILURES: readonly (readonly [RegExp, GitFailure])[] = [
  [
    /repository not found|repository '[^']*' not found|does not appear to be a git repository|returned error: 404/iu,
    { code: "remoteNotFound" },
  ],
  [
    /terminal prompts disabled|could not read (?:username|password)|authentication failed|invalid username or (?:password|token)|permission denied \(|host key verification failed|returned error: 40[13]/iu,
    { code: "authFailed" },
  ],
  [
    /could not resolve host|failed to connect to|connection (?:timed out|refused|reset)|network is unreachable|operation timed out|no route to host/iu,
    { code: "network" },
  ],
];

export function failure(gitFailure: GitFailure): { ok: false; failure: GitFailure } {
  return { ok: false, failure: gitFailure };
}

export function mapRunFailure(runFailure: GitRunFailure, repoPath: string): GitFailure {
  switch (runFailure.code) {
    case "gitMissing":
      return { code: "gitMissing" };
    case "cwdMissing":
      return { code: "notARepo", path: runFailure.cwd };
    case "outputOverflow":
      return { code: "outputOverflow", limitBytes: runFailure.limitBytes };
    case "timeout":
      return { code: "timeout" };
    case "cancelled":
      return { code: "cancelled" };
    case "exited": {
      console.error(`git exited with ${runFailure.exitCode ?? "signal"}: ${runFailure.stderr}`);
      if (NOT_A_REPO.test(runFailure.stderr)) {
        return { code: "notARepo", path: repoPath };
      }
      if (
        /unknown revision|bad revision|ambiguous argument|not a valid (?:commit|object) name/iu.test(
          runFailure.stderr,
        )
      ) {
        return { code: "unknownRevision" };
      }
      return { code: "unexpected" };
    }
    default:
      return assertNever(runFailure);
  }
}

export function remoteFailureDetail(stderr: string): string {
  const lines = withoutUnshowable(stderr)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const remote = lines.find((line) => /^remote:\s*\S/u.test(line));
  const fatal = lines.findLast((line) => /^(?:fatal|error):/u.test(line));
  const chosen = redactUrlCredentials(remote ?? fatal ?? lines.at(-1) ?? "git gave no reason");
  return chosen.length > REMOTE_DETAIL_MAX ? `${chosen.slice(0, REMOTE_DETAIL_MAX - 1)}…` : chosen;
}

function knownRemoteFailure(stderr: string): GitFailure | null {
  const missingRef = /couldn't find remote ref (\S+)/iu.exec(stderr)?.[1];
  if (missingRef !== undefined) {
    return { code: "remoteRefMissing", ref: missingRef.slice(0, 512) };
  }
  return REMOTE_FAILURES.find(([pattern]) => pattern.test(stderr))?.[1] ?? null;
}

export function mapRemoteFailure(
  runFailure: GitRunFailure,
  repoPath: string,
  unknown: "remote" | "local" = "remote",
): GitFailure {
  if (runFailure.code !== "exited") {
    return mapRunFailure(runFailure, repoPath);
  }
  const { stderr } = runFailure;
  const known = knownRemoteFailure(stderr);
  if (known === null && unknown === "local") {
    return mapRunFailure(runFailure, repoPath);
  }
  console.error(`git (remote) exited with ${runFailure.exitCode ?? "signal"}: ${stderr}`);
  if (known !== null) {
    return known;
  }
  if (NOT_A_REPO.test(stderr)) {
    return { code: "notARepo", path: repoPath };
  }
  return { code: "remoteFailed", detail: remoteFailureDetail(stderr) };
}

export async function runGit(
  runner: GitRunner,
  request: GitRunRequest,
): Promise<GitResult<string>> {
  const result = await runner.run(request);
  return result.ok
    ? { ok: true, value: result.stdout }
    : failure(mapRunFailure(result.failure, request.cwd));
}

export async function runRemoteGit(
  runner: GitRunner,
  request: GitRunRequest,
  unknown: "remote" | "local" = "remote",
): Promise<GitResult<void>> {
  const result = await runner.run(request);
  return result.ok
    ? { ok: true, value: undefined }
    : failure(mapRemoteFailure(result.failure, request.cwd, unknown));
}

export function done(result: GitResult<unknown>): GitResult<void> {
  return result.ok ? { ok: true, value: undefined } : result;
}
