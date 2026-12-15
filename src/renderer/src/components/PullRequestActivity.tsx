import { useRef, useState, type ReactElement, type RefObject } from "react";
import {
  Check,
  ChevronDown,
  Clock,
  MessageSquare,
  X,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CircleX,
  Layers,
  MessagesSquare,
  type LucideIcon,
} from "lucide-react";
import type { CommitSha } from "../../../shared/git";
import type { GitHubPullRequestActivity } from "../../../shared/github-ipc";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import { Markdown } from "@/components/Markdown";
import { Avatar } from "@/components/Avatar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
  reviewerFaces,
  type ReviewerFace,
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
      <li className="inline-flex min-w-0 items-center gap-1.5 [&>a]:truncate [&>span]:truncate">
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
      {/* One row, held open while either answer is on its way, so nothing under it moves; items
          that do not fit wrap whole onto the next line rather than being clipped. */}
      <div className="mt-0.5 flex min-h-5 flex-wrap items-center gap-x-4 gap-y-1 py-1 whitespace-nowrap">
        {view.kind === "shown" && (
          <StripItems pr={pr} activity={view.activity} reviewedHead={reviewedHead} me={me} />
        )}
        {shown !== null && (
          <button
            type="button"
            aria-expanded={open}
            onClick={toggle}
            className="flex w-fit shrink-0 cursor-pointer items-center gap-1 rounded-sm text-text-muted outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {descriptionLabel(null)}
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
  const faces = reviewerFaces(activity.reviews, activity.requested, me);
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
      {reviewers !== null && faces.length > 0 && <ReviewersView item={reviewers} faces={faces} />}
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

/** Faces shown before the rest are counted. */
const FACES_SHOWN = 5;

/** Who reviewed and who is asked, as a row of small faces; where each stands is in the hover,
 * one line per reviewer, and the sentence is what a screen reader hears. */
function ReviewersView({
  item,
  faces,
}: {
  item: StripItem;
  faces: readonly ReviewerFace[];
}): ReactElement {
  const sentence = [item.text, item.tooltip].filter((part) => part !== null).join(". ");
  const rest = faces.length - FACES_SHOWN;
  return (
    <li className="inline-flex shrink-0 items-center">
      <TooltipHint
        content={
          <span className="flex flex-col gap-1.5 py-0.5">
            {faces.map((face) => (
              <span key={face.key} className="flex items-center gap-2">
                <StandMark stand={face.stand} />
                <span className="font-medium">{face.name}</span>
                <span className="opacity-70">{standWords(face.stand)}</span>
              </span>
            ))}
          </span>
        }
        side="bottom"
        align="start"
      >
        <span role="img" aria-label={sentence} className="flex items-center gap-1">
          {faces.slice(0, FACES_SHOWN).map((face) => (
            <Face key={face.key} face={face} />
          ))}
          {rest > 0 && <span className="ml-0.5 text-xs text-text-faint tabular-nums">+{rest}</span>}
        </span>
      </TooltipHint>
    </li>
  );
}

function Face({ face }: { face: ReviewerFace }): ReactElement {
  return (
    <span
      className={cn(
        "relative grid size-4 shrink-0 place-items-center overflow-hidden rounded-full bg-muted text-[9px] font-medium text-muted-foreground",
        face.stand === "waiting" && "opacity-60",
      )}
    >
      {face.name.slice(0, 1).toUpperCase()}
      <Avatar key={face.avatar ?? ""} src={face.avatar} className="absolute inset-0 size-full" />
    </span>
  );
}

function StandMark({ stand }: { stand: ReviewerFace["stand"] }): ReactElement {
  const { Icon, tone } = standGlyph(stand);
  return (
    <span className={cn("grid size-3.5 shrink-0 place-items-center rounded-full", tone)}>
      <Icon aria-hidden="true" strokeWidth={3} className="size-2.5" />
    </span>
  );
}

function standWords(stand: ReviewerFace["stand"]): string {
  switch (stand) {
    case "changesRequested":
      return "requested changes";
    case "approved":
      return "approved";
    case "commented":
      return "commented";
    case "waiting":
      return "not reviewed yet";
  }
}

function standGlyph(stand: ReviewerFace["stand"]): { Icon: LucideIcon; tone: string } {
  switch (stand) {
    case "changesRequested":
      return { Icon: X, tone: "bg-diff-del-fg text-white" };
    case "approved":
      return { Icon: Check, tone: "bg-diff-add-fg text-white" };
    case "commented":
      return { Icon: MessageSquare, tone: "bg-text-muted text-white" };
    case "waiting":
      return { Icon: Clock, tone: "bg-text-faint text-white" };
  }
}

/** Where this pull request stands in its stack; the layers themselves are behind it. */
function StackItemView({ pr, item }: { pr: PullRequest; item: StackItem }): ReactElement {
  // The popover opens on this pull request's row, however deep in the stack it is.
  const current = useRef<HTMLSpanElement>(null);
  return (
    <li className="inline-flex shrink-0 items-center">
      <Popover>
        <PopoverTrigger className="-mx-1 inline-flex cursor-pointer items-center gap-1.5 rounded-sm px-1 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[popup-open]:text-foreground">
          <Layers aria-hidden="true" className="size-4 shrink-0 text-text-faint" />
          {item.text}
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-text-faint" />
        </PopoverTrigger>
        <PopoverContent align="start" initialFocus={current} className="w-96 p-1.5">
          <p className="px-2 pt-1 pb-2 text-xs text-text-muted">{item.tooltip}</p>
          <ol className="max-h-80 overflow-y-auto">
            {item.layers.map((layer) => (
              <li key={layer.number}>
                <StackLayerRow pr={pr} layer={layer} currentRef={current} />
              </li>
            ))}
          </ol>
        </PopoverContent>
      </Popover>
    </li>
  );
}

function StackLayerRow({
  pr,
  layer,
  currentRef,
}: {
  pr: PullRequest;
  layer: StackLayerLink;
  currentRef: RefObject<HTMLSpanElement | null>;
}): ReactElement {
  const words = (
    <>
      <span className="w-5 shrink-0 text-right text-text-faint tabular-nums">{layer.position}</span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          layer.state === null ? "text-foreground" : "text-text-muted",
        )}
      >
        {layer.title}
      </span>
      {layer.state !== null && <span className="shrink-0 text-text-faint">{layer.state}</span>}
      <span className="shrink-0 text-text-faint tabular-nums">#{layer.number}</span>
    </>
  );
  const row = "flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm";
  return layer.current ? (
    <span
      ref={currentRef}
      tabIndex={-1}
      aria-current="page"
      className={cn(row, "bg-muted font-medium outline-none")}
    >
      {words}
    </span>
  ) : (
    <a
      href={pullRequestUrl({ ...pr, number: layer.number })}
      className={cn(row, "outline-none hover:bg-muted/70 focus-visible:bg-muted")}
    >
      {words}
    </a>
  );
}

type DescriptionBodyProps = Extract<DescriptionView, { kind: "shown" }> & { pr: PullRequest };

/** The author's description, opened: rendered by the app's one prose renderer with GitHub's
 * shorthand linked and no diagram drawn, and, the app drawing no HTML, with the template comments
 * a description is full of dropped (`descriptionMarkdown`) and every other tag read as the words,
 * images and breaks it shows (`descriptionHtml`). */
function DescriptionBody({ pr, text, cutShort }: DescriptionBodyProps): ReactElement {
  return (
    <div className="mt-2 max-h-96 overflow-y-auto border-l border-border pl-3">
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
