import type { ReactElement, ReactNode } from "react";
import { ExternalLink, GitPullRequest } from "lucide-react";
import type { PullRequest } from "../../../shared/pull-request";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { openFilesPageOnGitHub, openPullRequestOnGitHub } from "@/lib/open-on-github";
import type { IdentityFacts } from "@/lib/pull-request-facts";
import {
  openPullRequestHint,
  pendingDraftsSentence,
  pullRequestFactsLine,
  pullRequestName,
} from "@/lib/pull-request-names";
import { useCoarseNow } from "@/lib/use-coarse-now";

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
// One block, and the one wrapper that spaces its lines: whatever sits under the pull request's
// name is a line of this section, so the gaps between them cannot drift apart. In order, every
// line but the first conditional:
//
// 1. The pull request's name and `Open on GitHub`. Always, from the artifact alone, so it
//    reads the same offline, for a private repository, and before GitHub has said anything.
//    Once GitHub has answered, its own title follows the name: the agent's title below says what
//    the change does, GitHub's is the one the reader recognises it by, and both stay.
// 2. What GitHub says about it — `Open · sam · into main from ws-queue` — once it has
//    (`lib/pull-request-facts.ts` decides the states). Absent until then, with no skeleton and no
//    "Loading…", the way the overview's stat row is simply absent until there is one. When GitHub
//    would not show a private pull request, this line says to whom, and what would let it see;
//    when it could not be asked at all, the line stays absent and the link's tooltip says why.
// 3. That the pull request moved past the commit the review read, with the way to fetch the new
//    commits and, once fetched, to ask the agent for a re-review (`PullRequestMovedLine`, which
//    `lib/pull-request-moved.ts` decides). A slot, because it is the one line with controls that
//    change anything, and it reads the stores it acts through.
// 4. The drafts the reader left pending on GitHub, only while there are some, with the way to
//    GitHub's Submit button. Drafts are invisible to the author until they are submitted there,
//    and forgetting to is the likeliest way this feature fails someone. Never a submit control:
//    the app does not submit (`main/github/never-submit.test.ts`).
// 5. What is happening on the pull request — checks, reviewers, conversations, the issues it
//    closes — and the author's description, folded (`PullRequestActivity`), for a reader who is
//    signed in. A slot too, drawn from what nothing above needs: the review's comments and the
//    fold's state. Last, because the lines above say what this pull request is and where the
//    reader stands on it, and these say what others are doing on it.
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
  /** What GitHub said about the pull request, as the block draws it. */
  facts: IdentityFacts;
  pending: PendingDrafts;
  /** The moved line, or null when the pull request's head is the commit the review read. */
  moved: ReactNode;
  /** The activity lines and the description fold, or null when there are none to draw. */
  activity: ReactNode;
};

export function PullRequestIdentity({
  pr,
  facts,
  pending,
  moved,
  activity,
}: PullRequestIdentityProps): ReactElement {
  // Here rather than in the overview: the minute tick that keeps "Merged 3d ago" true repaints
  // this block, not the document.
  const now = useCoarseNow();
  const name = pullRequestName(pr);
  const title = facts.kind === "loaded" ? facts.info.title : null;
  const heading = title === null ? name : `${name} · ${title}`;
  return (
    <section aria-label={`Pull request ${name}`} className="mb-6 flex flex-col gap-1">
      <div className="flex min-w-0 items-center gap-2 text-sm text-foreground">
        <GitPullRequest aria-hidden="true" className="size-4 shrink-0 text-text-muted" />
        <TooltipHint content={heading} whenTruncated side="bottom" align="start">
          <span className="min-w-0 truncate select-text">
            {name}
            {title !== null && <span className="text-text-muted"> · </span>}
            {title}
          </span>
        </TooltipHint>
        <TooltipHint
          content={
            <span className="flex flex-col gap-1">
              <ShortcutHint id="pr.openOnGitHub" label={openPullRequestHint(pr)} />
              {facts.kind === "unchecked" && <span>{facts.hint}</span>}
            </span>
          }
          side="bottom"
          align="start"
        >
          <Button
            variant="ghost"
            size="xs"
            className="shrink-0 text-text-muted"
            onClick={() => openPullRequestOnGitHub(pr)}
          >
            <ExternalLink />
            Open on GitHub
          </Button>
        </TooltipHint>
      </div>
      {facts.kind === "loaded" && (
        <p className="pl-6 text-xs break-words text-text-muted select-text">
          {pullRequestFactsLine(facts.info, now)}
        </p>
      )}
      {facts.kind === "hidden" && (
        <p className="pl-6 text-xs leading-snug text-text-faint">
          <WithSettingsLink text={facts.sentence} />
        </p>
      )}
      {moved}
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
      {activity}
    </section>
  );
}
