import * as z from "zod";

export const RepoPath = z
  .string()
  .max(4096, { error: "Repo path is too long" })
  .refine((path) => path.startsWith("/"), {
    error: "Repo path must be absolute",
  });
export type RepoPath = z.infer<typeof RepoPath>;

export const CommitSha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u, {
  error: "Commit sha must be a full lowercase hex hash",
});
export type CommitSha = z.infer<typeof CommitSha>;

// oxlint-disable-next-line no-control-regex -- matching control chars is the point of this deny-list
const BRANCH_NAME_FORBIDDEN = /[\u0000-\u0020\u007F~^:?*[\\]|\.\.|@\{|\/\/|^[-./]|[./]$|\.lock$/u;

export const BranchName = z
  .string()
  .min(1)
  .max(255)
  .refine((name) => !BRANCH_NAME_FORBIDDEN.test(name), {
    error: "Not a valid git branch name",
  });
export type BranchName = z.infer<typeof BranchName>;

export function isGitBranchName(name: string): boolean {
  if (!BranchName.safeParse(name).success || name === "@" || name === "HEAD") {
    return false;
  }
  return name
    .split("/")
    .every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"));
}

export const ReviewRef = z.union([CommitSha, BranchName]);
export type ReviewRef = z.infer<typeof ReviewRef>;

// oxlint-disable-next-line no-control-regex -- rejecting control bytes is the point of this deny-list
const FILE_PATH_FORBIDDEN = /[\u0000-\u001F]/u;

export const FilePath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) =>
      !FILE_PATH_FORBIDDEN.test(path) && !path.startsWith("/") && !path.split("/").includes(".."),
    { error: "Not a valid repo-relative file path" },
  );
export type FilePath = z.infer<typeof FilePath>;

export const CommitSelection = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("commitRange"), first: CommitSha, last: CommitSha }),
  z.object({ kind: z.literal("commitRangeWithUncommitted"), first: CommitSha }),
  z.object({ kind: z.literal("uncommitted") }),
]);
export type CommitSelection = z.infer<typeof CommitSelection>;

export const DiffSelection = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("branches"), base: BranchName, head: BranchName }),
  z.object({ kind: z.literal("reviewRefs"), base: ReviewRef, head: ReviewRef }),
  ...CommitSelection.options,
]);
export type DiffSelection = z.infer<typeof DiffSelection>;

export const GitFailure = z.discriminatedUnion("code", [
  z.object({ code: z.literal("gitMissing") }),
  z.object({ code: z.literal("notARepo"), path: z.string() }),
  z.object({ code: z.literal("unknownRevision") }),
  z.object({ code: z.literal("invalidRange") }),
  z.object({ code: z.literal("outputOverflow"), limitBytes: z.number().int().positive() }),
  z.object({ code: z.literal("timeout") }),
  z.object({ code: z.literal("unexpected") }),
  z.object({ code: z.literal("authFailed") }),
  z.object({ code: z.literal("remoteNotFound") }),
  z.object({ code: z.literal("remoteRefMissing"), ref: z.string().max(512) }),
  z.object({ code: z.literal("network") }),
  z.object({ code: z.literal("remoteFailed"), detail: z.string().max(400) }),
  z.object({ code: z.literal("cancelled") }),
]);
export type GitFailure = z.infer<typeof GitFailure>;

export type GitResult<T> = { ok: true; value: T } | { ok: false; failure: GitFailure };

export function GitResultOf<Value extends z.ZodType>(value: Value) {
  return z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value }),
    z.object({ ok: z.literal(false), failure: GitFailure }),
  ]);
}

export const RepoInfo = z.object({
  path: RepoPath,
  name: z.string().min(1),
});
export type RepoInfo = z.infer<typeof RepoInfo>;

export const OpenRepoOutcome = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("opened"), repo: RepoInfo }),
  z.object({ kind: z.literal("canceled") }),
]);
export type OpenRepoOutcome = z.infer<typeof OpenRepoOutcome>;

export const BranchList = z.object({
  branches: z.array(BranchName),
  defaultBranch: BranchName.nullable(),
  currentBranch: BranchName.nullable(),
});
export type BranchList = z.infer<typeof BranchList>;

export const Commit = z.object({
  sha: CommitSha,
  shortSha: z.string().min(4),
  author: z.string(),
  authoredAt: z.iso.datetime({ offset: true }),
  subject: z.string(),
});
export type Commit = z.infer<typeof Commit>;

export const LogEntry = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("uncommitted") }),
  z.object({ kind: z.literal("commit"), commit: Commit }),
]);
export type LogEntry = z.infer<typeof LogEntry>;

export const CommitLog = z.object({ entries: z.array(LogEntry) });
export type CommitLog = z.infer<typeof CommitLog>;

export const Patch = z.object({
  patch: z.string(),
});
export type Patch = z.infer<typeof Patch>;

export const FileAtRef = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("present"), text: z.string() }),
  z.object({ kind: z.literal("absent") }),
]);
export type FileAtRef = z.infer<typeof FileAtRef>;

export const RepoRequest = z.object({ repoPath: RepoPath });
export type RepoRequest = z.infer<typeof RepoRequest>;

export const LogRange = z.object({ base: ReviewRef.nullable(), head: ReviewRef });
export type LogRange = z.infer<typeof LogRange>;

export const LogRequest = z.object({ repoPath: RepoPath, range: LogRange.nullable() });
export type LogRequest = z.infer<typeof LogRequest>;

export const DiffRequest = z.object({ repoPath: RepoPath, selection: DiffSelection });
export type DiffRequest = z.infer<typeof DiffRequest>;

export const FileContentsSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ref"), ref: ReviewRef }),
  z.object({ kind: z.literal("parentOf"), commit: CommitSha }),
  z.object({ kind: z.literal("head") }),
  z.object({ kind: z.literal("worktree") }),
]);
export type FileContentsSource = z.infer<typeof FileContentsSource>;

export const FileContentsRequest = z.object({
  repoPath: RepoPath,
  source: FileContentsSource,
  path: FilePath,
});
export type FileContentsRequest = z.infer<typeof FileContentsRequest>;

export const OpenRepoResponse = GitResultOf(OpenRepoOutcome);
export type OpenRepoResponse = GitResult<OpenRepoOutcome>;

export const BranchesResponse = GitResultOf(BranchList);
export type BranchesResponse = GitResult<BranchList>;

export const LogResponse = GitResultOf(CommitLog);
export type LogResponse = GitResult<CommitLog>;

export const DiffResponse = GitResultOf(Patch);
export type DiffResponse = GitResult<Patch>;

export const FileContentsResponse = GitResultOf(FileAtRef);
export type FileContentsResponse = GitResult<FileAtRef>;
