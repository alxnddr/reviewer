import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { assertNever } from "../../shared/assert";
import { errnoCode } from "../../shared/errors";
import type {
  FileAtRef,
  FileContentsRequest,
  FileContentsSource,
  GitResult,
  RepoPath,
} from "../../shared/git";
import { failure, mapRunFailure } from "./failure";
import type { GitRunner } from "./runner";

function isPathAbsentAtRef(stderr: string): boolean {
  return /does not exist in|exists on disk, but not in/iu.test(stderr);
}

function revForShowSource(
  source: Extract<FileContentsSource, { kind: "ref" | "parentOf" | "head" }>,
): string {
  switch (source.kind) {
    case "ref":
      return source.ref;
    case "parentOf":
      return `${source.commit}^`;
    case "head":
      return "HEAD";
    default:
      return assertNever(source);
  }
}

export async function getFileContents(
  runner: GitRunner,
  request: FileContentsRequest,
): Promise<GitResult<FileAtRef>> {
  const { repoPath, source, path } = request;
  if (source.kind === "worktree") {
    return readWorktreeFile(repoPath, path);
  }
  const result = await runner.run({
    cwd: repoPath,
    subcommand: "show",
    args: [`${revForShowSource(source)}:${path}`],
  });
  if (result.ok) return { ok: true, value: { kind: "present", text: result.stdout } };
  if (result.failure.code === "exited" && isPathAbsentAtRef(result.failure.stderr)) {
    return { ok: true, value: { kind: "absent" } };
  }
  return failure(mapRunFailure(result.failure, repoPath));
}

async function readWorktreeFile(repoPath: RepoPath, path: string): Promise<GitResult<FileAtRef>> {
  try {
    const text = await readFile(join(repoPath, path), "utf8");
    return { ok: true, value: { kind: "present", text } };
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "EISDIR") {
      return { ok: true, value: { kind: "absent" } };
    }
    return failure({ code: "unexpected" });
  }
}
