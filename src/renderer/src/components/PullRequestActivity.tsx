import { useState, type ReactElement } from "react";
import {
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleX,
  Layers,
  MessagesSquare,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { CommitSha } from "../../../shared/git";
import type { GitHubPullRequestActivity } from "../../../shared/github-ipc";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import { Markdown } from "@/components/Markdown";
import { TooltipHint } from "@/components/ui/tooltip";
import { isDescriptionOpen, setDescriptionOpen } from "@/lib/description-fold";
import { githubChecksPageUrl } from "@/lib/github-links";
import {
  checksItem,
  descriptionLabel,
  openConversations,
  reviewersItem,
  stackItem,
  type ActivityView,
  type ChecksItem,
  type DescriptionView,
  type StackItem,
  type StackLayerLink,
  type StripItem,
} from "@/lib/pull-request-activity";
import { cn } from "@/lib/utils";

// What is happening on the pull request, the last parts of the pull request block
// (`PullRequestIdentity.tsx`) on the Summary of a review of it: one wrapping status strip of
// short items (the checks, the reviewers, the open conversations), then the author's own
// description, folded. Every string comes from `lib/pull-request-activity.ts`; this file draws
// them.
//
// One strip, not a line per item: the items are three answers read together ("is CI red, has
// anyone objected, is something being discussed"), and as lines they were three more grey rows
// in a block the reader called cramped. At 720px the strip is one line; at the minimum window it
// wraps to two. The detail an item used to spell inline (which checks fail, who is still asked)
// is in its tooltip.
//
// **Quiet.** An item is drawn only when GitHub said something for it; a withheld part, a failure,
// a reader with no sign-in: nothing, and no prompt to sign in. While the answer is on its way the
// strip holds its one row open, empty, and the fold holds its row while GitHub's account of the
// pull request is on its way, so the agent's title does not move under the reader when they land.
//
// **Links, not actions.** Every link opens a page on github.com in the reader's browser — an
// ordinary `<a href>`, which main hands to the OS through the https-only door
// (`main/external-links.ts`). There is no button here that would act on GitHub: no resolve, no
// re-run, no request, no submit (`main/github/never-submit.test.ts`). No avatar, no remote image.
//
// **The description fold stays as the reader left it** for the rest of the launch, per pull
// request, not per mount (`lib/description-fold.ts` says why). Open, it is capped at 24rem and
// scrolls inside itself: a pull request template can run to pages, and the agent's title under it
// must stay reachable.

const LINK_CLASS =
  "underline decoration-text-faint underline-offset-2 hover:text-foreground hover:decoration-foreground";

const CHECK_ICONS: Readonly<Record<ChecksItem["tone"], LucideIcon>> = {
  passing: CircleCheck,
  failing: CircleX,
  running: CircleDashed,
};

type ItemProps = {
  icon: LucideIcon;
  item: StripItem;
  /** Where the item links, or null for words alone. */
  href: string | null;
  warning?: boolean;
};

/** One item of the strip: a glyph and its words, linked when there is a page for it, with its
 * tooltip when it has one. */
function Item({ icon: Icon, item, href, warning = false }: ItemProps): ReactElement {
  const words =
    href === null ? (
      <span className="select-text">{item.text}</span>
    ) : (
      <a href={href} className={cn(LINK_CLASS, warning && "text-warning")}>
        {item.text}
      </a>
    );
  return (
    <TooltipHint content={item.tooltip} side="bottom" align="start">
      <li className="inline-flex min-w-0 items-center gap-1.5">
        <Icon
          aria-hidden="true"
          className={cn("size-4 shrink-0", warning ? "text-warning" : "text-text-faint")}
        />
        {words}
      </li>
    </TooltipHint>
  );
}

type PullRequestActivityProps = {
  pr: PullRequest;
  view: ActivityView;
  /** The commit the review read, when it says. */
  reviewedHead: CommitSha | null;
  /** The reader's login as GitHub knows it, so an item can say "you". */
  me: string | null;
  description: DescriptionView;
};

export function PullRequestActivity({
  pr,
  view,
  reviewedHead,
  me,
  description,
}: PullRequestActivityProps): ReactElement | null {
  const [open, setOpen] = useState(() => isDescriptionOpen(pr));
  const shown = description.kind === "shown" ? description : null;
  const waiting = view.kind === "waiting" || description.kind === "waiting";
  if (view.kind !== "shown" && shown === null && !waiting) {
    return null;
  }
  const toggle = (): void => {
    setDescriptionOpen(pr, !open);
    setOpen(!open);
  };
  return (
    <>
      {/* One row, held open while either answer is on its way, so nothing under it moves. */}
      <div className="mt-2 flex min-h-5 flex-wrap items-center gap-x-5 gap-y-1.5 pl-6">
        {view.kind === "shown" && (
          <StripItems pr={pr} activity={view.activity} reviewedHead={reviewedHead} me={me} />
        )}
        {shown !== null && (
          <button
            type="button"
            aria-expanded={open}
            onClick={toggle}
            className="flex w-fit cursor-pointer items-center gap-1 rounded-sm text-text-muted outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {descriptionLabel(shown.author)}
            <ChevronRight
              aria-hidden="true"
              className={cn(
                "size-4 shrink-0 text-text-faint transition-transform",
                open && "rotate-90",
              )}
            />
          </button>
        )}
      </div>
      {open && shown !== null && <DescriptionBody pr={pr} {...shown} />}
    </>
  );
}

type StripItemsProps = Omit<PullRequestActivityProps, "view" | "description"> & {
  activity: GitHubPullRequestActivity;
};

function StripItems({ pr, activity, reviewedHead, me }: StripItemsProps): ReactElement | null {
  const checks =
    activity.checks === null ? null : checksItem(activity.checks, activity.head, reviewedHead);
  const reviewers = reviewersItem(activity.reviews, activity.requested, me);
  const conversations = openConversations(activity.threads, activity.threadCount);
  const stack = stackItem(activity.stack, pr);
  if (checks === null && reviewers === null && conversations === null && stack === null) {
    return null;
  }
  return (
    <ul aria-label="On GitHub" className="contents text-text-muted">
      {stack !== null && <StackItemView pr={pr} item={stack} />}
      {checks !== null && (
        <Item
          icon={CHECK_ICONS[checks.tone]}
          item={checks}
          href={githubChecksPageUrl(pr)}
          warning={checks.tone === "failing"}
        />
      )}
      {reviewers !== null && <Item icon={Users} item={reviewers} href={null} />}
      {conversations !== null && (
        <Item
          icon={MessagesSquare}
          item={{ text: conversations, tooltip: null }}
          href={pullRequestUrl(pr)}
        />
      )}
    </ul>
  );
}

/** Where this pull request stands in its stack, then each layer's number, the others linked. */
function StackItemView({ pr, item }: { pr: PullRequest; item: StackItem }): ReactElement {
  return (
    <li className="inline-flex min-w-0 items-center gap-1.5">
      <Layers aria-hidden="true" className="size-4 shrink-0 text-text-faint" />
      <TooltipHint content={item.tooltip} side="bottom" align="start">
        <span className="select-text">{item.text}</span>
      </TooltipHint>
      {item.layers.length > 0 && (
        <span className="ml-1 inline-flex items-center gap-2 tabular-nums">
          {item.layers.map((slot) =>
            slot.kind === "gap" ? (
              <TooltipHint
                key={`gap-${slot.layers[0]?.number ?? 0}`}
                content={<span className="whitespace-pre-line">{slot.tooltip}</span>}
                side="bottom"
                align="start"
              >
                <span className="text-text-faint">{`… ${slot.layers.length} more`}</span>
              </TooltipHint>
            ) : (
              <StackNumber key={slot.layer.number} pr={pr} layer={slot.layer} />
            ),
          )}
        </span>
      )}
    </li>
  );
}

function StackNumber({ pr, layer }: { pr: PullRequest; layer: StackLayerLink }): ReactElement {
  return (
    <TooltipHint content={layer.tooltip} side="bottom" align="start">
      {layer.current ? (
        <span
          aria-current="page"
          className="rounded-full bg-foreground/[0.07] px-1.5 font-medium text-foreground"
        >
          #{layer.number}
        </span>
      ) : (
        <a
          href={pullRequestUrl({ ...pr, number: layer.number })}
          className={cn(LINK_CLASS, layer.merged && "text-text-faint")}
        >
          #{layer.number}
        </a>
      )}
    </TooltipHint>
  );
}

type DescriptionBodyProps = Extract<DescriptionView, { kind: "shown" }> & { pr: PullRequest };

/** The author's description, opened: rendered by the app's one prose renderer with GitHub's
 * shorthand linked and no diagram drawn, and, the app drawing no HTML, with the template comments
 * a description is full of dropped (`descriptionMarkdown`) and every other tag read as the words,
 * images and breaks it shows (`descriptionHtml`). */
function DescriptionBody({ pr, text, cutShort }: DescriptionBodyProps): ReactElement {
  return (
    <div className="mt-2 ml-6 max-h-96 overflow-y-auto border-l border-border pl-3">
      <Markdown
        text={text}
        github={pr}
        descriptionHtml
        className="space-y-2 text-sm leading-relaxed text-foreground"
      />
      {cutShort && (
        <p className="mt-2 text-text-faint">
          {"Cut short here. "}
          <a href={pullRequestUrl(pr)} className={LINK_CLASS}>
            The rest is on GitHub.
          </a>
        </p>
      )}
    </div>
  );
}
