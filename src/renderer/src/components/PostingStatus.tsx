import { type ReactElement } from "react";
import { Send } from "lucide-react";
import { pullRequestLabel } from "../../../shared/pull-request";
import { Button } from "@/components/ui/button";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { githubPostFailureMessage } from "@/lib/github-failure-message";
import { stoppedLine, unverifiedReason } from "@/lib/github-posting";
import { cn } from "@/lib/utils";
import { usePostSheetStore } from "@/stores/post-sheet";
import { blockedReason, type PostingView } from "@/lib/use-posting-view";

type PostingStatusProps = {
  view: PostingView;
  onBeforeSettings?: () => void;
  lineClassName?: string;
};

export function PostingStatus({
  view,
  onBeforeSettings,
  lineClassName,
}: PostingStatusProps): ReactElement {
  const { posting, pr, reader } = view;
  const asked = posting.askedAs ?? reader;
  const stopped = stoppedLine(posting, asked);
  const unverified = unverifiedReason(posting);
  const blocked = blockedReason(view);
  const link = onBeforeSettings === undefined ? {} : { onBeforeOpen: onBeforeSettings };
  return (
    <>
      {posting.busy ? (
        <span className={lineClassName}>Posting to {pullRequestLabel(pr)}…</span>
      ) : (
        stopped !== null && (
          <span className={cn(lineClassName, "text-warning")}>
            <WithSettingsLink text={stopped} {...link} />
          </span>
        )
      )}
      {!posting.busy && unverified !== null && (
        <span className={cn(lineClassName, "text-text-faint")}>
          Not checked against GitHub just now:{" "}
          <WithSettingsLink text={githubPostFailureMessage(unverified, reader)} {...link} />
        </span>
      )}
      {!posting.busy && blocked !== null && (
        <span className={cn(lineClassName, "text-text-faint")}>
          <WithSettingsLink text={blocked} {...link} />
        </span>
      )}
    </>
  );
}

export function PostReadyButton({ view }: { view: PostingView }): ReactElement {
  const open = usePostSheetStore((state) => state.open);
  return (
    <Button variant="outline" size="sm" onClick={() => open(view.sessionId)}>
      <Send aria-hidden="true" data-icon="inline-start" />
      {`Post ${view.sheet.readyCount} to GitHub…`}
    </Button>
  );
}
