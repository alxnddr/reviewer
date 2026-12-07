import type { ReactElement } from "react";
import { ExternalLink, GitPullRequest } from "lucide-react";
import type { PullRequest } from "../../../shared/pull-request";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { openFilesPageOnGitHub, openPullRequestOnGitHub } from "@/lib/open-on-github";
import {
  openPullRequestHint,
  pendingDraftsSentence,
  pullRequestName,
} from "@/lib/pull-request-names";

// Which pull request this review is of, and the way to it: the first thing in the overview's
// reading column, above the agent's title, for a review that names one. "Is this the PR my
// teammate asked about, and where is it?" answered in one glance before anything the agent
// wrote is read.
//
// Part of the document, not a bar. The overview's header bar was removed because everything
// it said was said again on the same screen (`OverviewScreen.tsx`); nothing here is — the
// rail's top bar carries the number, not the repository, and nothing else on the page names
// or links the pull request. It does not replace the agent's title either: that title says
// what the change does, while the pull request's name is how the reader recognises it.
//
// Three lines, two of them conditional:
//
// 1. The pull request's name and `Open on GitHub`. Always, from the artifact alone, so it
//    reads the same offline, for a private repository, and before GitHub has said anything.
// 2. `facts`, what GitHub says about it (title, state, author, branches) once something asks
//    GitHub for them. Absent until then, with no skeleton and no "Loading…", the way the
//    overview's stat row is simply absent until there is one.
// 3. The drafts the reader left pending on GitHub, only while there are some, with the way to
//    GitHub's Submit button. Drafts are invisible to the author until they are submitted there,
//    and forgetting to is the likeliest way this feature fails someone. Never a submit control:
//    the app does not submit (`main/github/never-submit.test.ts`).
//
// No avatar, and no remote image of any kind: the app draws none, and one here would be a
// fetch on every open.

/** Drafts in the reader's pending review on this pull request, as the session last heard. */
export type PendingDrafts = {
  count: number;
  /** False when GitHub could not confirm the record just now — the count is its last word. */
  checked: boolean;
};

type PullRequestIdentityProps = {
  pr: PullRequest;
  /** Line two: what GitHub says about the pull request, drawn by whoever asked GitHub. Null
   * while nothing has, which is every review today. */
  facts: ReactElement | null;
  pending: PendingDrafts;
};

export function PullRequestIdentity({
  pr,
  facts,
  pending,
}: PullRequestIdentityProps): ReactElement {
  const name = pullRequestName(pr);
  return (
    <section aria-label={`Pull request ${name}`} className="mb-6 flex flex-col gap-1">
      <div className="flex min-w-0 items-center gap-2 text-sm text-foreground">
        <GitPullRequest aria-hidden="true" className="size-4 shrink-0 text-text-muted" />
        <TooltipHint content={name} whenTruncated side="bottom" align="start">
          <span className="min-w-0 truncate select-text">{name}</span>
        </TooltipHint>
        <TooltipHint
          content={<ShortcutHint id="pr.openOnGitHub" label={openPullRequestHint(pr)} />}
          side="bottom"
          align="start"
        >
          <Button
            variant="ghost"
            size="xs"
            className="text-text-muted"
            onClick={() => openPullRequestOnGitHub(pr)}
          >
            <ExternalLink />
            Open on GitHub
          </Button>
        </TooltipHint>
      </div>
      {facts}
      {pending.count > 0 && (
        <p className="flex flex-wrap items-center gap-x-1.5 pl-6 text-xs text-text-muted">
          {pendingDraftsSentence(pending.count, pending.checked)}
          <TooltipHint
            content="Your pending review waits on the pull request's Files tab for you to submit it there."
            side="bottom"
            align="start"
          >
            <Button
              variant="ghost"
              size="xs"
              className="h-5 px-1 text-xs text-foreground"
              onClick={() => openFilesPageOnGitHub(pr)}
            >
              Finish your review
            </Button>
          </TooltipHint>
        </p>
      )}
    </section>
  );
}
