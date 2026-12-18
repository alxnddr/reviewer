import type { ReactElement } from "react";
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
import { shortSha } from "@/lib/refs";
import { selectActiveSlice, useReviewStore, selectActivePr } from "@/stores/review";

export function HeadMovedDialog(): ReactElement {
  const question = useReviewStore((state) => selectActiveSlice(state)?.posting.headMoved ?? null);
  const reviewedHead = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.reviewedHead ?? null,
  );
  const pr = useReviewStore(selectActivePr);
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
