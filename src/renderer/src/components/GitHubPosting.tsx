import type { ReactElement } from "react";
import { Send } from "lucide-react";
import { countLabel } from "../../../shared/plural";
import { pullRequestLabel } from "../../../shared/pull-request";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipHint } from "@/components/ui/tooltip";
import { PostingStatus } from "@/components/PostingStatus";
import { shortSha } from "@/lib/refs";
import { postingStatusShown, usePostingView } from "@/lib/use-posting-view";
import { RailFoot } from "@/components/rail";
import { usePostSheetStore } from "@/stores/post-sheet";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

export function PostingFoot(): ReactElement | null {
  const view = usePostingView();
  const open = usePostSheetStore((state) => state.open);
  if (view === null) {
    return null;
  }
  const { sheet, pr } = view;
  const onGitHub = sheet.rows.some((row) => row.group === "onGitHub");
  const entry = sheet.rows.length > 0 && (view.canPostHere || onGitHub);
  if (!entry && !postingStatusShown(view)) {
    return null;
  }
  const ready = sheet.readyCount;
  return (
    <RailFoot className="flex-wrap">
      <PostingStatus view={view} lineClassName="w-full" />
      {entry && (
        <TooltipHint
          content={`Read every comment for the author, then post them to ${pullRequestLabel(pr)} as pending drafts. Only you see them until you submit the review on GitHub.`}
          side="top"
          align="start"
        >
          <Button
            variant="chrome"
            size="xs"
            aria-label={
              ready === 0
                ? "Post to GitHub…"
                : `Post to GitHub…, ${countLabel(ready, "comment")} ready`
            }
            onClick={() => open(view.sessionId)}
          >
            <Send />
            Post to GitHub…
            {ready > 0 && (
              <span className="ml-0.5 rounded-full bg-border/70 px-1.5 text-2xs leading-4 font-medium text-foreground tabular-nums">
                {ready}
              </span>
            )}
          </Button>
        </TooltipHint>
      )}
    </RailFoot>
  );
}

export function HeadMovedDialog(): ReactElement {
  const question = useReviewStore((state) => selectActiveSlice(state)?.posting.headMoved ?? null);
  const reviewedHead = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.reviewedHead ?? null,
  );
  const pr = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.pr ?? null);
  const confirmHeadMoved = useReviewStore((state) => state.confirmHeadMoved);
  const dismissHeadMoved = useReviewStore((state) => state.dismissHeadMoved);
  const count = question?.ids.length ?? 0;
  const submitting = question?.submit != null;
  const words = headMovedWords(submitting, count);

  return (
    <Dialog
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) {
          dismissHeadMoved();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {pr === null ? "The pull request" : pullRequestLabel(pr)} has moved on
          </DialogTitle>
          <DialogDescription>
            {words.what} to it. GitHub&apos;s head is now{" "}
            <code className="font-mono">{question === null ? "" : shortSha(question.head)}</code>,
            past the commit this review read
            {reviewedHead === null ? "" : " "}
            {reviewedHead !== null && <code className="font-mono">{shortSha(reviewedHead)}</code>}.{" "}
            {words.consequence}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => dismissHeadMoved()}>
            {submitting ? "Don't submit" : "Don't post"}
          </Button>
          <Button onClick={() => void confirmHeadMoved()}>{words.confirm}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type HeadMovedWords = { what: string; consequence: string; confirm: string };

function headMovedWords(submitting: boolean, count: number): HeadMovedWords {
  const pinned = `${count === 1 ? "The comment is" : "The comments are"} pinned to the reviewed commit, so GitHub will show ${count === 1 ? "it" : "them"} as outdated. The lines may have changed since.`;
  if (submitting) {
    return {
      what:
        count === 0
          ? "Submitting your review"
          : `Submitting your review with ${countLabel(count, "comment")}`,
      consequence: count === 0 ? "Your review is of the reviewed commit." : pinned,
      confirm: "Submit anyway",
    };
  }
  return {
    what: `Posting ${countLabel(count, "comment")}`,
    consequence: pinned,
    confirm: count === 1 ? "Post anyway" : `Post ${count} anyway`,
  };
}
