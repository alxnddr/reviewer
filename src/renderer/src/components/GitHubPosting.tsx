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
import { PostingStatus, postingStatusShown, usePostingView } from "@/components/PostSheet";
import { RailFoot } from "@/components/rail";
import { usePostSheetStore } from "@/stores/post-sheet";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

// The review-level half of posting comments to a pull request (Layer C), in the rail: one way
// into the Post to GitHub sheet (`PostSheet.tsx`) with the number of comments ready to go, and
// what posting is doing or why it cannot. Beside it, the one question a moved pull request
// raises. The per-card half — Post, the state — is `CommentPostable`'s.
//
// **One button, not two.** The foot used to carry Post all (N), which sent the batch unseen, and
// Open on GitHub once a draft was pending. Both moved into the sheet: its Post N sends what the
// reader has just read, row by row, and Submit review… sits in its footer beside the pending
// count. The overview's pending line opens the same panel, so the rail no longer repeats it, and a
// foot of two chrome buttons became one that says where it goes and how many are waiting.
//
// **Why the foot of the Comments section.** `rail.tsx` already has the vocabulary: a `RailFoot` is
// "the line under a list: how far through it you are, how to select more of it", and an action
// over that very list is exactly that. The section bar's `action` slot was the
// other candidate and is already the agent-bound action (Copy all as prompt): two actions bound
// for two different readers — the agent and the PR's author — side by side on one 36px bar would
// read as one kind of thing. A floating control over the diff (the doc-return pill's place) was
// the third, and is wrong for a reason of its own: the batch spans the whole review, and a pill
// would claim the bottom of the pane the comment stepper already shares. So the foot, drawn under
// the list whether the list is open or folded — the reader marks cards in the diff, often with
// the list folded, and the count has to be where they will look for it — and only while there is
// something to say.
//
// **When the button is drawn**: while the window can post here and some comment has text for the
// author, or while something is already on GitHub (the sheet is where a pending draft is removed
// and the review finished). Without a way to post and with nothing on GitHub, the foot is one
// quiet line that links to Settings ▸ GitHub, rather than a door to a sheet that could only say
// the same.
//
// **What the foot says** is `PostingStatus`, the lines the sheet draws over its list too: a post
// on its way, the failure that stopped one and where its comments stand on GitHub (`stoppedLine`),
// the states not checked against GitHub just now, and why there is no Post. After a refused
// sign-in that is one sentence, not two (`blockedSaysMore`).
//
// **The head-moved question is a dialog**, not a line in the foot: Post on a card can raise it
// with the rail put away (⌘B), and it is the one moment the app asks before posting. A post from
// the sheet raises the same one, over the sheet.

/** The foot under the Comments section — or nothing, when there is nothing to post or say. */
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
    // A sentence takes a line of its own above the button: at the rail's width a sentence beside
    // it would leave each a word wide.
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

/** "The pull request has moved on. Post anyway?", for the session on screen. */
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
  const what = submitting
    ? count === 0
      ? "Submitting your review"
      : `Submitting your review with ${countLabel(count, "comment")}`
    : `Posting ${countLabel(count, "comment")}`;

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
            {what} to it. GitHub&apos;s head is now{" "}
            <code className="font-mono">{question?.head.slice(0, 7) ?? ""}</code>, past the commit
            this review read
            {reviewedHead === null ? "" : " "}
            {reviewedHead !== null && <code className="font-mono">{reviewedHead.slice(0, 7)}</code>}
            .{" "}
            {submitting && count === 0
              ? "Your review is of the reviewed commit."
              : `${count === 1 ? "The comment is" : "The comments are"} pinned to the reviewed commit, so GitHub will show ${count === 1 ? "it" : "them"} as outdated. The lines may have changed since.`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => dismissHeadMoved()}>
            {submitting ? "Don't submit" : "Don't post"}
          </Button>
          <Button onClick={() => void confirmHeadMoved()}>
            {submitting ? "Submit anyway" : count === 1 ? "Post anyway" : `Post ${count} anyway`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
