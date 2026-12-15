import type { ReactElement, ReactNode } from "react";
import {
  ExternalLink,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  RotateCw,
} from "lucide-react";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type { GitHubPullRequestInfo } from "../../../shared/github-ipc";
import { Avatar } from "@/components/Avatar";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { openFilesPageOnGitHub } from "@/lib/open-on-github";
import type { IdentityFacts } from "@/lib/pull-request-facts";
import { refreshFailureLine } from "@/lib/pull-request-refresh";
import type { ReaderRefresh } from "@/stores/pull-request-facts";
import {
  githubTitleShown,
  type BranchSpelling,
  openPullRequestHint,
  pendingDraftsSentence,
  pullRequestBranches,
  pullRequestStateWords,
  pullRequestName,
} from "@/lib/pull-request-names";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { cn } from "@/lib/utils";

export type RefreshControl = { state: ReaderRefresh | null; onRefresh: () => void };

export type PendingDrafts = {
  count: number;
  checked: boolean;
  onSubmit: (() => void) | null;
};

type PullRequestIdentityProps = {
  pr: PullRequest;
  agentTitle: string;
  facts: IdentityFacts;
  pending: PendingDrafts;
  moved: ReactNode;
  activity: ReactNode;
  refresh: RefreshControl | null;
};

export function PullRequestIdentity({
  pr,
  agentTitle,
  facts,
  pending,
  moved,
  activity,
  refresh,
}: PullRequestIdentityProps): ReactElement {
  const now = useCoarseNow();
  const name = pullRequestName(pr);
  const title =
    facts.kind === "loaded" && githubTitleShown(facts.info.title, agentTitle)
      ? facts.info.title
      : null;
  return (
    <section
      aria-label={`Pull request ${name}`}
      className="border-b border-border bg-muted/50 text-sm leading-5"
    >
      <div className="mx-auto max-w-3xl px-6 pt-3 pb-2 short:pt-2 short:pb-1">
        <div className="flex items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="flex min-w-0 items-center gap-2">
              <StateIcon state={facts.kind === "loaded" ? stateOf(facts.info) : null} />
              <TooltipHint
                content={
                  <span className="flex flex-col gap-1">
                    <span>
                      <ShortcutHint id="pr.openOnGitHub" label={openPullRequestHint(pr)} />
                    </span>
                    {facts.kind === "unchecked" && <span>{facts.hint}</span>}
                  </span>
                }
                side="bottom"
                align="start"
              >
                <a
                  href={pullRequestUrl(pr)}
                  className="inline-flex min-w-0 items-center gap-1 rounded-sm font-medium text-foreground outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <span className="[overflow-wrap:anywhere]">{name}</span>
                  <ExternalLink aria-hidden="true" className="size-3.5 shrink-0 text-text-faint" />
                </a>
              </TooltipHint>
            </span>
            {facts.kind === "loaded" && <FactsLine info={facts.info} now={now} />}
            {title !== null && (
              <span className="min-w-0 text-text-faint select-text [overflow-wrap:anywhere]">
                {title}
              </span>
            )}
          </div>
          {refresh !== null && (
            <RefreshButton
              asking={refresh.state?.phase === "asking"}
              onRefresh={refresh.onRefresh}
            />
          )}
        </div>
        {refresh?.state?.phase === "failed" && (
          <p className="mt-1 text-text-muted select-text">
            {refreshFailureLine(refresh.state.failure)}
          </p>
        )}
        {facts.kind === "hidden" && (
          <p className="mt-1 text-text-muted">
            <WithSettingsLink text={facts.sentence} />
          </p>
        )}
        {moved}
        {activity}
        {pending.count > 0 && (
          <div className="mt-2 flex flex-col gap-1 text-text-muted">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="select-text">
                {pendingDraftsSentence(pending.count, pending.checked)}
              </span>
              {pending.onSubmit === null ? (
                <TooltipHint
                  content="Your pending review waits on the pull request's Files tab for you to submit it there."
                  side="bottom"
                  align="start"
                >
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-5 px-1.5 text-sm text-foreground"
                    onClick={() => openFilesPageOnGitHub(pr)}
                  >
                    Finish on GitHub
                    <ExternalLink aria-hidden="true" data-icon="inline-end" className="size-3.5" />
                  </Button>
                </TooltipHint>
              ) : (
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-5 px-1.5 text-sm text-foreground"
                  onClick={pending.onSubmit}
                >
                  Submit review…
                </Button>
              )}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

function RefreshButton({
  asking,
  onRefresh,
}: {
  asking: boolean;
  onRefresh: () => void;
}): ReactElement {
  return (
    <TooltipHint content={<ShortcutHint id="pr.refresh" />} side="bottom" align="end">
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={asking ? "Refreshing from GitHub" : "Refresh from GitHub"}
        disabled={asking}
        onClick={onRefresh}
        className="-my-0.5 shrink-0 text-text-muted"
      >
        <RotateCw aria-hidden="true" className={cn("size-3.5", asking && "animate-spin")} />
      </Button>
    </TooltipHint>
  );
}

type PullRequestState = "open" | "draft" | "merged" | "closed";

function stateOf(info: GitHubPullRequestInfo): PullRequestState {
  switch (info.state) {
    case "open":
      return info.draft ? "draft" : "open";
    case "merged":
      return "merged";
    case "closed":
      return "closed";
  }
}

function stateInk(state: PullRequestState): { text: string; pill: string } {
  switch (state) {
    case "open":
      return { text: "text-diff-add-fg", pill: "bg-diff-add-bg text-diff-add-fg" };
    case "draft":
      return { text: "text-text-muted", pill: "bg-muted text-muted-foreground" };
    case "merged":
      return { text: "text-accent-strong", pill: "bg-accent text-accent-strong" };
    case "closed":
      return { text: "text-diff-del-fg", pill: "bg-diff-del-bg text-diff-del-fg" };
  }
}

function StateIcon({ state }: { state: PullRequestState | null }): ReactElement {
  const className = cn(
    "size-4 shrink-0",
    state === null ? "text-text-muted" : stateInk(state).text,
  );
  switch (state) {
    case null:
    case "open":
      return <GitPullRequest aria-hidden="true" className={className} />;
    case "draft":
      return <GitPullRequestDraft aria-hidden="true" className={className} />;
    case "merged":
      return <GitMerge aria-hidden="true" className={className} />;
    case "closed":
      return <GitPullRequestClosed aria-hidden="true" className={className} />;
  }
}

function FactsLine({ info, now }: { info: GitHubPullRequestInfo; now: Date }): ReactElement {
  const branches = pullRequestBranches(info);
  return (
    <>
      <span
        className={cn(
          "shrink-0 rounded-full px-2 text-xs leading-5 font-medium whitespace-nowrap select-text",
          stateInk(stateOf(info)).pill,
        )}
      >
        {pullRequestStateWords(info, now)}
      </span>
      {info.author !== null && (
        <span className="flex shrink-0 items-center gap-1.5 text-text-muted select-text">
          <Avatar key={info.authorAvatar ?? ""} src={info.authorAvatar} className="size-4" />
          {info.author}
        </span>
      )}
      {branches !== null && <Branches branches={branches} />}
    </>
  );
}

function Branches({ branches }: { branches: BranchSpelling }): ReactElement {
  const shown = (
    <span className="min-w-0 text-text-muted select-text [overflow-wrap:anywhere]">
      {branches.shown}
    </span>
  );
  return branches.shown === branches.full ? (
    shown
  ) : (
    <TooltipHint content={branches.full} side="bottom" align="start">
      {shown}
    </TooltipHint>
  );
}
