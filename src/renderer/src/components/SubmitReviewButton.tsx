import type { ReactElement } from "react";
import { LoaderCircle } from "lucide-react";
import { countLabel } from "../../../shared/plural";
import { pullRequestLabel } from "../../../shared/pull-request";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { submitButton, type SubmitButton } from "@/lib/github-submit-panel";
import { openPostSheet, usePostingView } from "@/lib/use-posting-view";

export function SubmitReviewButton(): ReactElement | null {
  const view = usePostingView();
  if (view === null) {
    return null;
  }
  const state = submitButton({
    busy: view.posting.busy,
    canPostHere: view.canPostHere,
    posting: view.sheet.batch.length,
    pending: view.sheet.pending,
  });
  return (
    <TooltipHint
      side="bottom"
      align="end"
      content={
        <ShortcutHint
          id="review.submit"
          label={`Submit your review on ${pullRequestLabel(view.pr)}`}
        />
      }
    >
      <Button
        size="sm"
        className="app-region-no-drag mr-1.5 min-w-28 gap-1.5 px-2.5 text-[13px]"
        aria-label={submitButtonName(state)}
        onClick={() => openPostSheet(view.sessionId)}
      >
        <SubmitButtonFace state={state} />
      </Button>
    </TooltipHint>
  );
}

function SubmitButtonFace({ state }: { state: SubmitButton }): ReactElement {
  switch (state.kind) {
    case "posting":
      return (
        <>
          <LoaderCircle aria-hidden="true" className="animate-spin" />
          Posting…
        </>
      );
    case "blocked":
      return <>Submit review</>;
    case "ready":
      return (
        <>
          Submit review
          {state.going > 0 && (
            <span className="min-w-4 rounded-full bg-primary-foreground/20 px-1 text-center text-2xs leading-4 font-medium tabular-nums">
              {state.going}
            </span>
          )}
        </>
      );
  }
}

function submitButtonName(state: SubmitButton): string {
  switch (state.kind) {
    case "posting":
      return "Posting…";
    case "blocked":
      return "Submit review…";
    case "ready":
      return state.going === 0
        ? "Submit review…"
        : `Submit review…, ${countLabel(state.going, "comment")} to go`;
  }
}
