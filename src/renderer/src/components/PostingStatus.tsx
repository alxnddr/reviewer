import { type ReactElement } from "react";
import { pullRequestLabel } from "../../../shared/pull-request";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { githubPostFailureMessage } from "@/lib/github-failure-message";
import { stoppedLine, unverifiedReason } from "@/lib/github-posting";
import { cn } from "@/lib/utils";
import { blockedReason, type PostingView } from "@/lib/use-posting-view";

type PostingStatusProps = {
  view: PostingView;
  onBeforeSettings?: () => void;
  lineClassName?: string;
  hideBlocked?: boolean;
};

export function PostingStatus({
  view,
  onBeforeSettings,
  lineClassName,
  hideBlocked = false,
}: PostingStatusProps): ReactElement {
  const { posting, pr, reader } = view;
  const asked = posting.askedAs ?? reader;
  const stopped = stoppedLine(posting, asked);
  const unverified = unverifiedReason(posting);
  const blocked = hideBlocked ? null : blockedReason(view);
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
