import type { PatchFile } from "../../../shared/diff/patch";
import type { GitHubCommentUrl } from "../../../shared/github-posting";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type { Comment } from "../../../shared/review";
import {
  githubDiffPath,
  githubFilesPageUrl,
  githubFilesUrl,
  githubFileUrl,
  sha256Hex,
  type DiffLines,
} from "./github-links";

export type GitHubFileTarget = { path: string; lines: DiffLines | null };

export type GitHubTargetView = {
  selectedFilePath: string | null;
  activeCommentId: string | null;
  comments: readonly Comment[];
  reviewedFiles: readonly PatchFile[] | null;
};

export function gitHubTargetFor(view: GitHubTargetView): GitHubFileTarget | null {
  const comment =
    view.activeCommentId === null
      ? undefined
      : view.comments.find((candidate) => candidate.id === view.activeCommentId);
  if (comment !== undefined) {
    return {
      path: githubDiffPath(comment.file, view.reviewedFiles),
      lines: { side: comment.side, startLine: comment.startLine, endLine: comment.endLine },
    };
  }
  return view.selectedFilePath === null ? null : { path: view.selectedFilePath, lines: null };
}

function openInBrowser(url: string): void {
  window.open(url, "_blank", "noopener");
}

export function openPostedCommentOnGitHub(url: GitHubCommentUrl): void {
  openInBrowser(url);
}

export function openPullRequestOnGitHub(pr: PullRequest): void {
  openInBrowser(pullRequestUrl(pr));
}

export function openFileOnGitHub(pr: PullRequest, target: GitHubFileTarget): void {
  sha256Hex(target.path).then(
    (digest) =>
      openInBrowser(
        target.lines === null
          ? githubFileUrl(pr, digest)
          : githubFilesUrl(pr, digest, target.lines),
      ),
    () => openInBrowser(githubFilesPageUrl(pr)),
  );
}

export function openFilesPageOnGitHub(pr: PullRequest): void {
  openInBrowser(githubFilesPageUrl(pr));
}
