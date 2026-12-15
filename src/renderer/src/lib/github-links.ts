import type { CommitSelection, CommitSha } from "../../../shared/git";
import type { GitHubDiffCheck, GitHubFailure } from "../../../shared/github-ipc";
import type { GitHubReference } from "../../../shared/markdown-autolinks";
import type { GitHubPullRequest, GitHubRepo, PullRequest } from "../../../shared/pull-request";
import { GITHUB_HOST, pullRequestUrl } from "../../../shared/pull-request";
import type { ReviewDiff, ReviewSide } from "../../../shared/review";
import { filesByAnchorPath, type PatchFile } from "../../../shared/diff/patch";
import { githubUncheckedReason } from "./github-failure-message";
import type { ReviewDrift } from "./review-drift";

export function diffLineFragment(side: ReviewSide, startLine: number, endLine: number): string {
  const letter = sideLetter(side);
  return startLine === endLine
    ? `${letter}${startLine}`
    : `${letter}${startLine}-${letter}${endLine}`;
}

function sideLetter(side: ReviewSide): "R" | "L" {
  switch (side) {
    case "additions":
      return "R";
    case "deletions":
      return "L";
  }
}

export function githubFilesPageUrl(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return `${pullRequestUrl(pr)}/files`;
  }
}

export type DiffLines = { side: ReviewSide; startLine: number; endLine: number };

// Files-view anchor: #diff-<sha256(path)>R<line> / L<line>; confirmed only on GitHub's classic Files page.
export function githubFilesUrl(pr: PullRequest, pathDigest: string, lines: DiffLines): string {
  switch (pr.host) {
    case "github.com":
      return `${githubFilesPageUrl(pr)}#diff-${pathDigest}${diffLineFragment(lines.side, lines.startLine, lines.endLine)}`;
  }
}

export function githubFileUrl(pr: PullRequest, pathDigest: string): string {
  switch (pr.host) {
    case "github.com":
      return `${githubFilesPageUrl(pr)}#diff-${pathDigest}`;
  }
}

function githubRepoUrl(repo: GitHubRepo): string {
  return `https://${GITHUB_HOST}/${repo.owner}/${repo.repo}`;
}

export function githubReferenceUrl(pr: PullRequest, reference: GitHubReference): string {
  switch (pr.host) {
    case "github.com":
      return githubReferenceOnGitHub(pr, reference);
  }
}

function githubReferenceOnGitHub(pr: GitHubPullRequest, reference: GitHubReference): string {
  switch (reference.kind) {
    case "issue":
      return `${githubRepoUrl(reference.repo ?? pr)}/issues/${reference.number}`;
    case "commit":
      return `${githubRepoUrl(pr)}/commit/${reference.sha}`;
    case "user":
      return `https://${GITHUB_HOST}/${reference.login}`;
  }
}

type ReviewedFilesInput = {
  reviewDiff: ReviewDiff | null;
  reviewSubrange: CommitSelection | null;
  reviewedHead: CommitSha | null;
  currentHead: CommitSha | null;
  files: readonly PatchFile[] | null;
};

export function reviewedFilesFor({
  reviewDiff,
  reviewSubrange,
  reviewedHead,
  currentHead,
  files,
}: ReviewedFilesInput): readonly PatchFile[] | null {
  if (reviewDiff === null || files === null) {
    return null;
  }
  switch (reviewDiff.kind) {
    case "frozenPatch":
      return files;
    case "refs":
      return reviewSubrange === null && reviewedHead !== null && currentHead === reviewedHead
        ? files
        : null;
  }
}

export function githubDiffPath(anchorFile: string, files: readonly PatchFile[] | null): string {
  return (
    (files === null ? undefined : filesByAnchorPath(files).get(anchorFile)?.path) ?? anchorFile
  );
}

export type GitHubCheckState =
  | { status: "checked"; check: GitHubDiffCheck; staleBecause: GitHubFailure | null }
  | { status: "unchecked"; failure: GitHubFailure };

export function settleGitHubCheck(
  previous: GitHubCheckState | null,
  answer: { ok: true; value: GitHubDiffCheck } | { ok: false; failure: GitHubFailure },
): GitHubCheckState {
  if (answer.ok) {
    return { status: "checked", check: answer.value, staleBecause: null };
  }
  return previous?.status === "checked"
    ? { ...previous, staleBecause: answer.failure }
    : { status: "unchecked", failure: answer.failure };
}

export function outsideGitHubDiff(state: GitHubCheckState | null, commentId: string): boolean {
  return (
    state?.status === "checked" &&
    state.check.kind === "compared" &&
    state.check.outside.includes(commentId)
  );
}

export function githubHeadOf(state: GitHubCheckState | null): CommitSha | null {
  return state?.status === "checked" && state.staleBecause === null ? state.check.head : null;
}

type GitHubCheckNote =
  | { kind: "unchecked"; failure: GitHubFailure }
  | { kind: "stale"; failure: GitHubFailure };

export function githubCheckNote(state: GitHubCheckState | null): GitHubCheckNote | null {
  if (state === null) {
    return null;
  }
  switch (state.status) {
    case "unchecked":
      return { kind: "unchecked", failure: state.failure };
    case "checked":
      return state.staleBecause === null ? null : { kind: "stale", failure: state.staleBecause };
  }
}

export const OUTSIDE_GITHUB_DIFF_NOTE = "Not in GitHub's diff";

export const OUTSIDE_GITHUB_DIFF_HINT =
  "GitHub's diff of this pull request doesn't include these lines, so the link may not land on them and GitHub may not take a line comment there. Expanding the file on GitHub can reach them, or post it as a comment on the file.";

type PrHeadDrift = { kind: "same" } | { kind: "moved"; known: "github" | "prRef" | "branch" };

type PrHeadDriftInput = {
  reviewedHead: CommitSha | null;
  githubHead: CommitSha | null;
  prHead: CommitSha | null;
  branchDrift: ReviewDrift | null;
};

// Any known PR head that differs is a move; the order only picks which one the tooltip names.
export function prHeadDrift({
  reviewedHead,
  githubHead,
  prHead,
  branchDrift,
}: PrHeadDriftInput): PrHeadDrift {
  if (reviewedHead === null) {
    return { kind: "same" };
  }
  if (githubHead !== null && githubHead !== reviewedHead) {
    return { kind: "moved", known: "github" };
  }
  if (prHead !== null && prHead !== reviewedHead) {
    return { kind: "moved", known: "prRef" };
  }
  if (githubHead !== null || prHead !== null) {
    return { kind: "same" };
  }
  return branchDrift === null ? { kind: "same" } : { kind: "moved", known: "branch" };
}

export const OPEN_ON_GITHUB_LABEL = "Copy & open on GitHub";

export function openOnGitHubHint(drift: PrHeadDrift, note: GitHubCheckNote | null): string {
  const tail = note === null ? "" : `. ${checkNoteSentence(note)}`;
  switch (drift.kind) {
    case "same":
      return `${OPEN_ON_GITHUB_LABEL}${tail}`;
    case "moved":
      return `${OPEN_ON_GITHUB_LABEL}. ${movedBecause(drift.known)}, so the pull request's lines may have shifted${tail}`;
  }
}

function checkNoteSentence(note: GitHubCheckNote): string {
  switch (note.kind) {
    case "unchecked":
      return `Not checked against GitHub's diff: ${githubUncheckedReason(note.failure)}`;
    case "stale":
      return `Checked against GitHub's diff earlier; checking again failed: ${githubUncheckedReason(note.failure)}`;
  }
}

function movedBecause(known: "github" | "prRef" | "branch"): string {
  switch (known) {
    case "github":
      return "The pull request on GitHub has moved past the reviewed commit";
    case "prRef":
      return "The pull request's head, as last fetched, has moved past the reviewed commit";
    case "branch":
      return "The local branch has moved past the reviewed commit (the pull request's own head is not known here)";
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function githubChecksPageUrl(pr: PullRequest): string {
  switch (pr.host) {
    case "github.com":
      return `${pullRequestUrl(pr)}/checks`;
  }
}
