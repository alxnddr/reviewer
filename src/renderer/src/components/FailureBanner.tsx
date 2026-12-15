import type { ReactElement, ReactNode } from "react";
import { XIcon } from "lucide-react";
import { GitFailureText } from "@/components/GitFailureText";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { editorOpenFailureMessage } from "@/lib/editor-open-failure-message";
import { gitFailureMessage } from "@/lib/git-failure-message";
import { reviewOpenFailureMessage } from "@/lib/review-open-failure-message";
import { useEditorStore } from "@/stores/editor";
import { useReviewStore } from "@/stores/review";

type FailureBannerProps = {
  message: string;
  body: ReactNode;
  onDismiss: () => void;
  action?: ReactNode;
};

function FailureBanner({ message, body, onDismiss, action }: FailureBannerProps): ReactElement {
  return (
    <div
      role="alert"
      className="flex shrink-0 items-center gap-3 border-b border-border bg-sidebar py-1.5 pr-3 pl-4"
    >
      <TooltipHint content={message} whenTruncated side="bottom" align="start">
        <p className="min-w-0 truncate text-sm">{body}</p>
      </TooltipHint>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {action}
        <TooltipHint content="Dismiss" side="bottom" align="end">
          <Button variant="chrome" size="icon-sm" aria-label="Dismiss" onClick={onDismiss}>
            <XIcon className="size-3.5" />
          </Button>
        </TooltipHint>
      </div>
    </div>
  );
}

export function OpenFailureBanner(): ReactElement | null {
  const failure = useReviewStore((state) =>
    state.activeSessionId === null ? null : state.openFailure,
  );
  const clearOpenFailure = useReviewStore((state) => state.clearOpenFailure);

  if (failure === null) {
    return null;
  }
  return (
    <FailureBanner
      message={gitFailureMessage(failure)}
      body={<GitFailureText failure={failure} />}
      onDismiss={clearOpenFailure}
    />
  );
}

export function ReviewOpenFailureBanner(): ReactElement | null {
  const failure = useReviewStore((state) => state.reviewOpenFailure);
  const locate = useReviewStore((state) => state.reviewOpenLocate);
  const clearReviewOpenFailure = useReviewStore((state) => state.clearReviewOpenFailure);
  const locateReviewRepository = useReviewStore((state) => state.locateReviewRepository);

  if (failure === null) {
    return null;
  }
  const message = reviewOpenFailureMessage(failure);
  return (
    <FailureBanner
      message={message}
      body={message}
      onDismiss={clearReviewOpenFailure}
      action={
        locate === null ? null : (
          <Button variant="chrome" size="sm" onClick={() => void locateReviewRepository(locate)}>
            Locate repository…
          </Button>
        )
      }
    />
  );
}

export function EditorOpenFailureBanner(): ReactElement | null {
  const failure = useEditorStore((state) => state.failure);
  const clearFailure = useEditorStore((state) => state.clearFailure);

  if (failure === null) {
    return null;
  }
  const message = editorOpenFailureMessage(failure);
  return <FailureBanner message={message} body={message} onDismiss={clearFailure} />;
}
