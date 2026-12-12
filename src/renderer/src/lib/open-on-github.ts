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

// Taking the reader to the pull request on github.com: the pull request itself (`G`, the File
// menu, the rail's bar, Review Pull Request…'s name and rows; the overview's pull request name is
// a plain link to the same address), a file or a comment's lines in its Files view (`⇧G`, a file
// header's control, a card's), its Files tab (Finish on GitHub, on the overview's pending line and
// in the Post to GitHub sheet), and a comment the reader posted (the card's Pending and Submitted
// marks). No API and no credential: the reader's browser is already signed in, and a link is all
// it needs.
//
// Every one of these leaves through `window.open`, which main never lets create a window: it
// hands the URL to `main/external-links.ts`, the https-only door every link in the app takes
// (`shared/external-url.ts`). Nothing here adds a channel or widens that door.
//
// `gitHubTargetFor` is the pure half — which file, which lines — and is tested. The opening
// itself is a `window.open` and a hash, and is left untested like the rest of the DOM edge.
//
// **The line is a request, not a promise.** The Files view's line anchor is unverified on
// GitHub's newer Files changed page (`lib/github-links.ts` says what was and was not seen), so
// the controls that use it say "at this file" and never name a line: the reader may land on
// the file's header, and a tooltip that promised line 40 would be wrong there.

/** Where `⇧G` goes: a path as GitHub's diff names it, and the lines of the focused comment, or
 * none for a focused file. */
export type GitHubFileTarget = { path: string; lines: DiffLines | null };

/** What decides the target, read off the session at the press. */
export type GitHubTargetView = {
  selectedFilePath: string | null;
  activeCommentId: string | null;
  comments: readonly Comment[];
  /** The reviewed diff's files (`reviewedFilesFor`), or null when the screen cannot vouch for
   * being it — then a comment's authored path is used as written. */
  reviewedFiles: readonly PatchFile[] | null;
};

/** The focused comment's lines, else the focused file, else nothing — the order `E` uses to
 * pick what to open in the editor (`editorRequestFor`), so the two keys agree about "focused". */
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

/** Open a github.com address in the reader's browser, through main's door. */
function openInBrowser(url: string): void {
  window.open(url, "_blank", "noopener");
}

/** Open a comment the reader posted, at its own place on GitHub. The address was held to https
 * on github.com when main recorded it (`GitHubCommentUrl`), and goes through the same door. */
export function openPostedCommentOnGitHub(url: GitHubCommentUrl): void {
  openInBrowser(url);
}

export function openPullRequestOnGitHub(pr: PullRequest): void {
  openInBrowser(pullRequestUrl(pr));
}

/** Open the pull request's Files view at a file, and at lines when the target has them. With no
 * digest (WebCrypto refused, which the app's secure context makes unlikely) it still opens the
 * right page, the Files view itself. */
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

/** The pull request's Files view, where GitHub's own Submit button for a pending review is. */
export function openFilesPageOnGitHub(pr: PullRequest): void {
  openInBrowser(githubFilesPageUrl(pr));
}
