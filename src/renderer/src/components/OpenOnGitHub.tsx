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

function useActivePullRequest(): PullRequest | null {
  return useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
}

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
