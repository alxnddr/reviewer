import type { ReactElement, ReactNode } from "react";
import { ExternalLink, GitPullRequest } from "lucide-react";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import { WithSettingsLink } from "@/components/GitHubSettingsLink";
import { Button } from "@/components/ui/button";
import { ShortcutHint } from "@/components/ui/kbd";
import { TooltipHint } from "@/components/ui/tooltip";
import { openFilesPageOnGitHub } from "@/lib/open-on-github";
import type { IdentityFacts } from "@/lib/pull-request-facts";
import {
  githubTitleShown,
  openPullRequestHint,
  pendingDraftsSentence,
  pullRequestFactsLine,
  pullRequestName,
} from "@/lib/pull-request-names";
import { useCoarseNow } from "@/lib/use-coarse-now";

// Which pull request this review is of, whether it is still what the reader is reading, and what
// others are doing on it: the first thing in the overview's reading column, above the agent's
// title, for a review that names one. One glance, before anything the agent wrote is read.
//
// Part of the document, not a bar, and set apart from it: a hairline and 32px under the block say
// "GitHub's part ends here, the agent's begins", so the agent's title reads as the start of its
// own part rather than one more grey line. The block is `text-sm` throughout, the name in the
// foreground and everything else muted. A block of 12px lines 4px apart was called cramped by the
// reader it was for; groups now sit 12px apart.
//
// In order, every part but the first conditional:
//
// 1. The name line: the pull request's name, which is the link to it (with the external-link
//    glyph after it), then GitHub's title when it says something the agent's title does not
//    (`githubTitleShown`). Always, from the artifact alone, so it reads the same offline, for a
//    private repository, and before GitHub has said anything. The name never truncates; GitHub's
//    title does first. There is no separate `Open on GitHub` button: it was a second control
//    beside a name that can be the link itself, on the line that truncates first at minimum
//    width.
// 2. The facts line, what GitHub says of it — `Open · sam · ws-queue → main` — once it has
//    (`lib/pull-request-facts.ts` decides the states). Its row is held while GitHub is asked, so
//    the title does not jump when the answer lands. When GitHub would not show a private pull
//    request, this line says to whom, and what would let it see; when it could not be asked at
//    all, the line stays empty and the link's tooltip says why.
// 3. The moved callout, only when the pull request moved past the commit the review read
//    (`PullRequestMovedLine`, which `lib/pull-request-moved.ts` decides). A slot, because it is
//    the one part with controls that change anything, and it reads the stores it acts through.
// 4. The status strip and the description fold (`PullRequestActivity`): checks, reviewers and
//    open conversations for a reader who is signed in, then the author's description, folded. A
//    slot too, drawn from what nothing above needs.
// 5. The pending line, last: the drafts the reader left pending on GitHub, with `Finish on GitHub`
//    (a link to the Files tab, where GitHub's own Submit is), and the `post` slot: how many
//    comments are ready to post and Post to GitHub…, which opens the sheet the rail's foot
//    opens under the same name (`PostSheet.tsx`'s `ReadyToPost`). Drawn while either has
//    something to say, so it appears with comments ready and nothing pending yet, and not at all
//    with neither. Drafts are
//    invisible to the author until they are submitted there, and forgetting to is the likeliest
//    way posting fails someone.
//    Never a submit control: the app does not submit (`main/github/never-submit.test.ts`).
//
// Cut from the block, each for a reason: the issues the pull request closes, and the note on
// GitHub conversations where this review comments, which belongs where comments are posted
// (`lib/pull-request-activity.ts` says both).
//
// No avatar, and no remote image of any kind: the app draws none, and one here would be a fetch
// on every open.

/** Drafts in the reader's pending review on this pull request, as the session last heard. */
export type PendingDrafts = {
  count: number;
  /** False when GitHub could not confirm the record just now — the count is its last word. */
  checked: boolean;
};

type PullRequestIdentityProps = {
  pr: PullRequest;
  /** The agent's title, drawn under the block; GitHub's is shown only when it differs. */
  agentTitle: string;
  /** What GitHub said about the pull request, as the block draws it. */
  facts: IdentityFacts;
  pending: PendingDrafts;
  /** The moved callout, its held row, or null when the head is the commit the review read. */
  moved: ReactNode;
  /** The status strip and the description fold, or null when there are none to draw. */
  activity: ReactNode;
  /** The control that posts this review's comments, drawn at the end of the pending line, or
   * null when there is none to offer. */
  post: ReactNode;
};

export function PullRequestIdentity({
  pr,
  agentTitle,
  facts,
  pending,
  moved,
  activity,
  post,
}: PullRequestIdentityProps): ReactElement {
  // Here rather than in the overview: the minute tick that keeps "Merged 3d ago" true repaints
  // this block, not the document.
  const now = useCoarseNow();
  const name = pullRequestName(pr);
  const title =
    facts.kind === "loaded" && githubTitleShown(facts.info.title, agentTitle)
      ? facts.info.title
      : null;
  return (
    <section
      aria-label={`Pull request ${name}`}
      className="mb-8 border-b border-border pb-6 text-sm leading-5"
    >
      <div className="flex min-w-0 items-center gap-2">
        <GitPullRequest aria-hidden="true" className="size-4 shrink-0 text-text-muted" />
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
          {/* The name gives way only to a name wider than the column, and GitHub's title (which
              shrinks a hundred times faster) has gone first. */}
          <a
            href={pullRequestUrl(pr)}
            className="inline-flex min-w-0 items-center gap-1 rounded-sm font-medium text-foreground outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="truncate">{name}</span>
            <ExternalLink aria-hidden="true" className="size-3.5 shrink-0 text-text-faint" />
          </a>
        </TooltipHint>
        {title !== null && (
          <TooltipHint content={title} whenTruncated side="bottom" align="start">
            <span className="min-w-0 shrink-[100] truncate text-text-muted select-text">
              <span aria-hidden="true" className="text-text-faint">
                {"· "}
              </span>
              {title}
            </span>
          </TooltipHint>
        )}
      </div>
      <FactsRow facts={facts} now={now} />
      {moved}
      {activity}
      {/* One row per errand, each sentence with its own action: run together on one line, the
          drafts' Finish on GitHub sat between them and the ready count, and read as belonging
          to either. */}
      {(pending.count > 0 || post !== null) && (
        <div className="mt-3 flex flex-col gap-1 pl-6 text-text-muted">
          {pending.count > 0 && (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="select-text">
                {pendingDraftsSentence(pending.count, pending.checked)}
              </span>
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
            </p>
          )}
          {post !== null && <p className="flex flex-wrap items-center gap-x-3 gap-y-1">{post}</p>}
        </div>
      )}
    </section>
  );
}

type FactsRowProps = { facts: IdentityFacts; now: Date };

/** The facts line, or its row held empty while GitHub is asked, so nothing under it moves when
 * the answer lands. A failure GitHub explained nothing about leaves no row: the tooltip on the
 * name says why. */
function FactsRow({ facts, now }: FactsRowProps): ReactElement | null {
  switch (facts.kind) {
    case "nothing":
      return <div aria-hidden="true" className="mt-1 h-5" />;
    case "loaded":
      return (
        <p className="mt-1 pl-6 break-words text-text-muted select-text">
          {pullRequestFactsLine(facts.info, now)}
        </p>
      );
    case "hidden":
      return (
        <p className="mt-1 pl-6 text-text-muted">
          <WithSettingsLink text={facts.sentence} />
        </p>
      );
    case "unchecked":
      return null;
  }
}
