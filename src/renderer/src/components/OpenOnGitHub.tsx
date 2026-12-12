import { memo, type ReactElement } from "react";
import { ExternalLink, GitPullRequest } from "lucide-react";
import type { PatchFile } from "../../../shared/diff/patch";
import { hasPostable } from "../../../shared/postable-comment";
import type { PullRequest } from "../../../shared/pull-request";
import type { Comment } from "../../../shared/review";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { reviewedFilesFor } from "@/lib/github-links";
import { gitHubTargetFor, openFileOnGitHub, openPullRequestOnGitHub } from "@/lib/open-on-github";
import { openPullRequestHint } from "@/lib/pull-request-names";
import { headShaOf } from "@/lib/session-projection";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

// The controls that take a reader from a review of a pull request to that pull request on
// github.com, and the `G` / `⇧G` keys and the File menu's command beside them. What they open,
// and through which door, is `lib/open-on-github.ts`'s; these are the faces.
//
// Each is drawn only for a review that names its pull request (`reviewOrigin.pr`, which main
// also fills for a review written in a Review Pull Request… worktree), and is absent, not
// disabled, otherwise: a review of a local branch has no pull request to open, and a greyed
// GitHub control on it would suggest there should be one.
//
// The file and comment controls use the pull request glyph rather than an outbound arrow,
// because the arrow is already the editor's (`OpenInEditorButton`) on the same file band, and two
// identical glyphs a few pixels apart would be told apart only by hovering.

/** The active review's pull request, or null. */
function useActivePullRequest(): PullRequest | null {
  return useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
}

/** The reviewed diff's files right now (`reviewedFilesFor`), read at the press rather than
 * subscribed to: a comment's GitHub path is wanted once per click. */
function reviewedFilesNow(): readonly PatchFile[] | null {
  const slice = selectActiveSlice(useReviewStore.getState());
  if (slice === null) {
    return null;
  }
  return reviewedFilesFor({
    reviewDiff: slice.reviewDiff,
    reviewSubrange: slice.reviewSubrange,
    reviewedHead: slice.reviewOrigin?.reviewedHead ?? null,
    currentHead: headShaOf(slice.log),
    files: slice.diff.phase === "loaded" ? slice.diff.files : null,
  });
}

/** What `G` (`"pullRequest"`) and `⇧G` (`"focused"`) do, and the File menu's Open Pull Request
 * on GitHub: read the active review at the press, and do nothing for one that names no pull
 * request or while a start tab is in front of it. */
export function openActiveOnGitHub(what: "pullRequest" | "focused"): void {
  const state = useReviewStore.getState();
  const slice = selectActiveSlice(state);
  const pr = slice?.reviewOrigin?.pr ?? null;
  if (slice === null || pr === null || state.activeStartTabId !== null) {
    return;
  }
  if (what === "pullRequest") {
    openPullRequestOnGitHub(pr);
    return;
  }
  const target = gitHubTargetFor({
    selectedFilePath: slice.selectedFilePath,
    activeCommentId: slice.activeCommentId,
    comments: slice.comments,
    reviewedFiles: reviewedFilesNow(),
  });
  if (target !== null) {
    openFileOnGitHub(pr, target);
  }
}

/** The pull request, as an icon: the rail's top bar names `#482`, and this sits at its end. */
export function OpenPullRequestIconButton(): ReactElement | null {
  const pr = useActivePullRequest();
  if (pr === null) {
    return null;
  }
  return (
    <TooltipHint
      content={<ShortcutHint id="pr.openOnGitHub" label={openPullRequestHint(pr)} />}
      side="bottom"
      align="end"
    >
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={openPullRequestHint(pr)}
        className="text-text-muted"
        onClick={() => openPullRequestOnGitHub(pr)}
      >
        <ExternalLink />
      </Button>
    </TooltipHint>
  );
}

/** One named pull request as an icon, for a surface that lists pull requests rather than
 * reading one — the Review Pull Request… dialog's heading and rows. The row's own click keeps
 * doing what it did; this sits beside it, never inside it, since a button in a button is no
 * button at all to a screen reader. */
export function OpenNamedPullRequestButton({
  pr,
  className,
}: {
  pr: PullRequest;
  className?: string;
}): ReactElement {
  const hint = openPullRequestHint(pr);
  return (
    <TooltipHint content={hint} side="top" align="end">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={hint}
        className={className ?? "shrink-0 text-text-muted"}
        onClick={() => openPullRequestOnGitHub(pr)}
      >
        <ExternalLink />
      </Button>
    </TooltipHint>
  );
}

const FILE_HINT = "Open this file in the pull request on GitHub";

/** On a file's header band, beside the editor's control: the file in the pull request's Files
 * view. A memo leaf with its own subscription, like every control on that band
 * (`DiffFileHeader.tsx` says why). The path is `PatchFile.path`, which is already the name
 * GitHub's diff gives the file. */
export const OpenFileOnGitHubButton = memo(function OpenFileOnGitHubButton({
  path,
}: {
  path: string;
}): ReactElement | null {
  const pr = useActivePullRequest();
  if (pr === null) {
    return null;
  }
  return (
    <TooltipHint content={FILE_HINT} side="bottom" align="start">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={FILE_HINT}
        className="text-text-muted"
        onClick={() => openFileOnGitHub(pr, { path, lines: null })}
      >
        <GitPullRequest />
      </Button>
    </TooltipHint>
  );
});

const COMMENT_HINT = "Open these lines' file in the pull request on GitHub";

/** On a comment card's toolbar, for a comment with no text for the author: the card's lines in
 * the pull request's Files view. A comment *with* that text already has Copy & open on GitHub
 * in its "For the author" block, which copies first, and a second door beside it would be the
 * same place by two names. */
export function OpenCommentOnGitHubButton({
  comment,
  className,
}: {
  comment: Comment;
  className?: string;
}): ReactElement | null {
  const pr = useActivePullRequest();
  if (pr === null || hasPostable(comment)) {
    return null;
  }
  const open = (): void => {
    const target = gitHubTargetFor({
      selectedFilePath: null,
      activeCommentId: comment.id,
      comments: [comment],
      reviewedFiles: reviewedFilesNow(),
    });
    if (target !== null) {
      openFileOnGitHub(pr, target);
    }
  };
  return (
    <TooltipHint content={COMMENT_HINT} side="top" align="end">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={COMMENT_HINT}
        className={className}
        onClick={open}
      >
        <GitPullRequest />
      </Button>
    </TooltipHint>
  );
}
