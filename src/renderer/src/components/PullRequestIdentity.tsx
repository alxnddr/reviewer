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

// Which pull request this review is of, whether it is still what the reader is reading, and what
// others are doing on it: the first thing in the Summary page's reading column, above the agent's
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
//    private repository, and before GitHub has said anything. Nothing on the line truncates; it
//    wraps. There is no separate `Open on GitHub` button: the name is the link.
// 2. The facts, what GitHub says of it — `Open · sam · ws-queue` — once it has, on the name's
//    line and wrapping under it (the branches as `pullRequestBranches` spells them)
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
// 5. The pending line, last: the drafts the reader left pending on GitHub, drawn only while there
//    are some, with `Submit review…`, which opens the Post to GitHub sheet's submit panel, or
//    `Finish on GitHub` (a link to the Files tab) while the window cannot post. Drafts are
//    invisible to the author until they are submitted, and forgetting to is the likeliest way
//    posting fails someone. The count ready to post and its Post to GitHub… used
//    to follow it here; on the Summary the Findings heading carries that door, beside the
//    findings it posts, and one page with two doors to one sheet is one too many.
//
// Refresh sits at the end of the name line, drawn only while gh can ask: it asks GitHub again
// for everything above and for where the review's comments stand (`lib/pull-request-refresh.ts`).
// While it asks its glyph turns and it takes no second press; a failure leaves one muted line
// under the name until the next press.
//
// Cut from the block, each for a reason: the issues the pull request closes, and the note on
// GitHub conversations where this review comments, which belongs where comments are posted
// (`lib/pull-request-activity.ts` says both).
//
// No avatar, and no remote image of any kind: the app draws none, and one here would be a fetch
// on every open.

/** The block's Refresh: how the reader's last press stands, and the press. */
export type RefreshControl = { state: ReaderRefresh | null; onRefresh: () => void };

/** Drafts in the reader's pending review on this pull request, as the session last heard. */
export type PendingDrafts = {
  count: number;
  /** False when GitHub could not confirm the record just now — the count is its last word. */
  checked: boolean;
  /** Opens the submit panel, or null while the window cannot post here. */
  onSubmit: (() => void) | null;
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
  /** Refresh, or null while nobody is signed in to ask as. */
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
  // Here rather than in the page: the minute tick that keeps "Merged 3d ago" true repaints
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
      // One banner, two rows: who and what on the first, what is happening on the second.
      className="border-b border-border bg-muted/50 text-sm leading-5"
    >
      <div className="mx-auto max-w-3xl px-6 pt-3 pb-2 short:pt-2 short:pb-1">
        {/* Every part wraps rather than truncating: a branch named the way people name them is
            wider than the column at 800px, and a cut one says nothing. */}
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

/** GitHub's own colour code for a pull request's state, in the app's palette. */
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

/** The state as a pill in its colour, the author with their picture, and the branches, each its
 * own item of the wrapping line so a long branch takes the next line rather than a cut. */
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
