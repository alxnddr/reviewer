import { type ReactElement, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import { pullRequestLabel, pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type { QueueRow } from "../../../shared/review-queue";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { githubFailureMessage } from "@/lib/github-failure-message";
import { type PastedEntry, type PullRequestState } from "@/lib/pasted-pull-request";
import { openPullRequestHint } from "@/lib/pull-request-names";
import { openInDialog } from "@/components/QueuePress";

export function PastedView({
  pasted,
  drawRow,
}: {
  pasted: PastedEntry;
  drawRow: (row: QueueRow, state: PullRequestState) => ReactElement;
}): ReactElement {
  switch (pasted.kind) {
    case "row":
      return drawRow(pasted.row, pasted.state);
    case "reading":
      return (
        <AddressRow pr={pasted.pr}>
          <span className="inline-flex items-center gap-1.5">
            <LoaderCircle aria-hidden="true" className="size-3 animate-spin" />
            Asking GitHub…
          </span>
        </AddressRow>
      );
    case "failed":
      return (
        <AddressRow pr={pasted.pr}>
          <WithSettingsLink text={githubFailureMessage(pasted.failure)} />
        </AddressRow>
      );
    case "unconnected":
      return <UnconnectedRow pr={pasted.pr} />;
  }
}

export function UnconnectedRow({ pr }: { pr: PullRequest }): ReactElement {
  return (
    <AddressRow pr={pr}>
      <Button size="sm" variant="outline" data-row-primary onClick={() => openInDialog(pr)}>
        Review Pull Request…
      </Button>
    </AddressRow>
  );
}

function AddressRow({ pr, children }: { pr: PullRequest; children: ReactNode }): ReactElement {
  const hint = openPullRequestHint(pr);
  return (
    <div className="-mx-2.5 flex flex-wrap items-center justify-between gap-x-3.5 gap-y-1 rounded-lg px-2.5 py-2 text-xs text-text-muted">
      <TooltipHint content={hint} side="top" align="start">
        <a
          data-start-row
          href={pullRequestUrl(pr)}
          aria-label={hint}
          className="min-w-0 truncate rounded-sm text-sm text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {pullRequestLabel(pr)}
        </a>
      </TooltipHint>
      {children}
    </div>
  );
}
