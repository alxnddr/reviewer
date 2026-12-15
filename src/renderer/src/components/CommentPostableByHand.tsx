import type { ReactElement } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import type { Comment } from "../../../shared/review";
import { postableComment } from "../../../shared/postable-comment";
import { CARD_ACTION } from "@/components/CardAction";
import { postableNow } from "@/components/CommentPostableText";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { useCopyFeedback } from "@/lib/copy-feedback";
import {
  OPEN_ON_GITHUB_LABEL,
  githubCheckNote,
  githubDiffPath,
  githubFilesPageUrl,
  githubFilesUrl,
  githubHeadOf,
  openOnGitHubHint,
  prHeadDrift,
  sha256Hex,
} from "@/lib/github-links";
import { byHandOffered, canPost } from "@/lib/github-posting";
import { reviewDrift } from "@/lib/review-drift";
import { useGitHubStore } from "@/stores/github";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

export function ByHandButtons({ comment }: { comment: Comment }): ReactElement | null {
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  const recorded = useReviewStore((state) => selectActiveSlice(state)?.reviewPath != null);
  const covered = useGitHubStore((state) => canPost(state.status, pr));
  const offered = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return (
      slice === null ||
      byHandOffered(comment, slice.posting, slice.githubCheck, covered && recorded)
    );
  });
  if (!offered) {
    return null;
  }
  return (
    <>
      <CopyPostableButton comment={comment} />
      <OpenOnGitHubButton comment={comment} />
    </>
  );
}

function CopyPostableButton({ comment }: { comment: Comment }): ReactElement {
  const { copied, confirm } = useCopyFeedback();

  const copy = (): void => {
    const text = postableComment(comment, postableNow().options);
    if (text === null) {
      return;
    }
    navigator.clipboard.writeText(text).then(confirm, () => {});
  };

  return (
    <TooltipHint content={copied ? "Copied" : "Copy for the author"} side="top" align="end">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={copied ? "Copied for the author" : "Copy for the author"}
        className={CARD_ACTION}
        onClick={copy}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </TooltipHint>
  );
}

function OpenOnGitHubButton({ comment }: { comment: Comment }): ReactElement | null {
  const { copied, confirm } = useCopyFeedback();
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  const reviewedHead = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.reviewedHead ?? null,
  );
  const reviewDiff = useReviewStore((state) => selectActiveSlice(state)?.reviewDiff ?? null);
  const log = useReviewStore((state) => selectActiveSlice(state)?.log ?? null);
  const prHead = useReviewStore((state) => selectActiveSlice(state)?.prHead ?? null);
  const githubCheck = useReviewStore((state) => selectActiveSlice(state)?.githubCheck ?? null);

  if (pr === null) {
    return null;
  }
  const drift = prHeadDrift({
    reviewedHead,
    githubHead: githubHeadOf(githubCheck),
    prHead,
    branchDrift: reviewDrift({ reviewedHead, reviewDiff, log }),
  });
  const hint = openOnGitHubHint(drift, githubCheckNote(githubCheck));

  const open = (): void => {
    const { options, reviewedFiles } = postableNow();
    const text = postableComment(comment, options);
    if (text === null) {
      return;
    }
    const lines = { side: comment.side, startLine: comment.startLine, endLine: comment.endLine };
    navigator.clipboard.writeText(text).then(
      () => {
        confirm();
        sha256Hex(githubDiffPath(comment.file, reviewedFiles)).then(
          (digest) => window.open(githubFilesUrl(pr, digest, lines), "_blank", "noopener"),
          () => window.open(githubFilesPageUrl(pr), "_blank", "noopener"),
        );
      },
      () => {},
    );
  };

  return (
    <TooltipHint content={copied ? "Copied. Opening GitHub" : hint} side="top" align="end">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={copied ? "Copied for the author, opening GitHub" : OPEN_ON_GITHUB_LABEL}
        className={CARD_ACTION}
        onClick={open}
      >
        {copied ? <Check /> : <ExternalLink />}
      </Button>
    </TooltipHint>
  );
}
