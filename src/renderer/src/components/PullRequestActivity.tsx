import { Fragment, useState, type ReactElement, type ReactNode } from "react";
import {
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  MessageSquareWarning,
  MessagesSquare,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { CommitSha } from "../../../shared/git";
import type { GitHubChecks, GitHubPullRequestActivity } from "../../../shared/github-ipc";
import { pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type { Comment } from "../../../shared/review";
import { Markdown } from "@/components/Markdown";
import { TooltipHint } from "@/components/ui/tooltip";
import { isDescriptionOpen, setDescriptionOpen } from "@/lib/description-fold";
import { githubChecksPageUrl } from "@/lib/github-links";
import {
  checksLine,
  closingIssues,
  conversationsLine,
  descriptionCutShort,
  descriptionLabel,
  descriptionMarkdown,
  OVERLAP_LEAD,
  overlappingThreads,
  overlapShown,
  reviewersLine,
  waitingRows,
  type ActivityView,
} from "@/lib/pull-request-activity";
import { cn } from "@/lib/utils";

// What is happening on the pull request, the last lines of the identity block
// (`PullRequestIdentity.tsx`) on the overview of a review of it: a line each for the checks, the
// reviewers, the open conversations — with a note when one sits where this review comments — and
// the issues it closes, then the author's own description, folded. Every sentence comes from
// `lib/pull-request-activity.ts`; this file draws the lines, and the block's one wrapper spaces
// them, so they are returned bare rather than in a box of their own.
//
// The order is the notes' reading order: is CI red (the agent's "ready" may be premature, or the
// failure is the finding), has anyone already approved or objected, is a finding already being
// discussed, what it closes, and last what the author said it does — folded, because the agent's
// overview below is the argument the reader came for and the description is what to check it
// against.
//
// **Quiet.** Each line is drawn only when GitHub said something for it; a withheld part, a
// failure, a reader with no sign-in: nothing, and no prompt to sign in. While the answer is on its
// way the two lines that are always drawn hold their rows open, empty, with the description fold
// under them — drawn when the pull request's account has come, its row held when not — so the
// agent's title does not move under the reader when it lands (`waitingRows`).
//
// **Links, not actions.** Every link opens a page on github.com in the reader's browser — an
// ordinary `<a href>`, which main hands to the OS through the https-only door
// (`main/external-links.ts`). There is no button here that would act on GitHub: no resolve, no
// re-run, no request, no submit (`main/github/never-submit.test.ts`). No avatar, no remote image.
//
// **The description fold stays as the reader left it** for the rest of the launch, per pull
// request, not per mount (`lib/description-fold.ts` says why).

const LINK_CLASS =
  "underline decoration-text-faint underline-offset-2 hover:text-foreground hover:decoration-foreground";

type RowProps = { icon: LucideIcon; iconClassName?: string | undefined; children: ReactNode };

/** One line: a glyph in the identity block's gutter, then its words. */
function Row({ icon: Icon, iconClassName, children }: RowProps): ReactElement {
  return (
    <div className="flex min-w-0 items-start gap-2 text-xs leading-4 text-text-muted">
      <Icon aria-hidden="true" className={cn("size-4 shrink-0 text-text-faint", iconClassName)} />
      <p className="min-w-0 break-words select-text">{children}</p>
    </div>
  );
}

type GitHubLinkProps = { href: string; children: ReactNode };

/** A link to a page on github.com. */
function GitHubLink({ href, children }: GitHubLinkProps): ReactElement {
  return (
    <a href={href} className={LINK_CLASS}>
      {children}
    </a>
  );
}

type JoinedProps = { items: readonly ReactNode[]; more: number };

/** Items joined the way `nameList` joins words: `a`, `a and b`, `a, b and c`, then `and 2 more`. */
function Joined({ items, more }: JoinedProps): ReactElement {
  return (
    <>
      {items.map((item, index) => (
        <Fragment key={index}>
          {index > 0 && (index === items.length - 1 && more === 0 ? " and " : ", ")}
          {item}
        </Fragment>
      ))}
      {more > 0 && ` and ${more} more`}
    </>
  );
}

const CHECK_ICONS: Readonly<Record<GitHubChecks["state"], LucideIcon>> = {
  passing: CircleCheck,
  failing: CircleX,
  running: CircleDashed,
  none: Circle,
};

type ChecksRowProps = {
  checks: GitHubChecks;
  pr: PullRequest;
  head: CommitSha | null;
  reviewedHead: CommitSha | null;
};

function ChecksRow({ checks, pr, head, reviewedHead }: ChecksRowProps): ReactElement {
  const line = checksLine(checks, pr, head, reviewedHead);
  const failing = line.tone === "failing";
  return (
    <Row icon={CHECK_ICONS[line.tone]} iconClassName={failing ? "text-warning" : undefined}>
      <a
        href={githubChecksPageUrl(pr)}
        className={cn(
          LINK_CLASS,
          failing && "text-warning",
          line.tone === "none" && "text-text-faint",
        )}
      >
        {line.summary}
      </a>
      {line.failing.length > 0 && (
        <>
          {": "}
          <Joined
            items={line.failing.map((check) => (
              <GitHubLink key={check.name} href={check.url}>
                {check.name}
              </GitHubLink>
            ))}
            more={line.moreFailing}
          />
        </>
      )}
      {line.newer && <span className="text-text-faint"> · on the newest commit</span>}
    </Row>
  );
}

type PullRequestActivityProps = {
  pr: PullRequest;
  view: ActivityView;
  /** The commit the review read, when it says — what its comments are numbered against. */
  reviewedHead: CommitSha | null;
  /** The review's comments, for the note on conversations that sit where one of them does. */
  comments: readonly Comment[];
  /** The reader's login as GitHub knows it, so a line can say "you". */
  me: string | null;
  /** The pull request's description and its author, once GitHub has said. */
  description: Description | null;
};

/** A pull request's description, and whose it is. */
type Description = { body: string; author: string | null };

export function PullRequestActivity({
  pr,
  view,
  reviewedHead,
  comments,
  me,
  description,
}: PullRequestActivityProps): ReactElement | null {
  switch (view.kind) {
    case "nothing":
      return null;
    case "waiting":
      return (
        <>
          {Array.from({ length: waitingRows(description !== null) }, (_, index) => (
            <div key={index} aria-hidden="true" className="h-4" />
          ))}
          {description !== null && <DescriptionFold pr={pr} {...description} />}
        </>
      );
    case "shown":
      return (
        <ActivityLines
          pr={pr}
          activity={view.activity}
          reviewedHead={reviewedHead}
          comments={comments}
          me={me}
          description={description}
        />
      );
  }
}

type ActivityLinesProps = Omit<PullRequestActivityProps, "view"> & {
  activity: GitHubPullRequestActivity;
};

function ActivityLines({
  pr,
  activity,
  reviewedHead,
  comments,
  me,
  description,
}: ActivityLinesProps): ReactElement {
  const reviewers = reviewersLine(activity.reviews, activity.requested, me);
  const conversations = conversationsLine(activity.threads, activity.threadCount);
  const overlaps = overlapShown(
    overlappingThreads({
      threads: activity.threads ?? [],
      comments,
      head: activity.head,
      reviewedHead,
      me,
    }),
  );
  const closes = closingIssues(activity.closes ?? []);
  return (
    <>
      {activity.checks !== null && (
        <ChecksRow
          checks={activity.checks}
          pr={pr}
          head={activity.head}
          reviewedHead={reviewedHead}
        />
      )}
      {reviewers !== null && <Row icon={Users}>{reviewers}</Row>}
      {conversations !== null && (
        <Row icon={MessagesSquare}>
          <GitHubLink href={pullRequestUrl(pr)}>{conversations}</GitHubLink>
        </Row>
      )}
      {overlaps.shown.length > 0 && (
        <Row icon={MessageSquareWarning} iconClassName="text-warning">
          {`${OVERLAP_LEAD} `}
          <Joined
            items={overlaps.shown.map((overlap) => {
              const words = `${overlap.label} by ${overlap.author}`;
              return overlap.url === null ? (
                <span key={overlap.label}>{words}</span>
              ) : (
                <GitHubLink key={overlap.label} href={overlap.url}>
                  {words}
                </GitHubLink>
              );
            })}
            more={overlaps.more}
          />
        </Row>
      )}
      {closes.length > 0 && (
        <Row icon={CircleDot}>
          {"Closes "}
          <Joined
            items={closes.map((issue) => (
              <TooltipHint key={issue.label} content={issue.title} side="bottom" align="start">
                <a href={issue.url} className={LINK_CLASS}>
                  {issue.label}
                </a>
              </TooltipHint>
            ))}
            more={0}
          />
        </Row>
      )}
      {description !== null && <DescriptionFold pr={pr} {...description} />}
    </>
  );
}

type DescriptionFoldProps = Description & { pr: PullRequest };

/** The author's description, folded by default; absent when there is none. Rendered by the app's
 * one prose renderer with GitHub's shorthand linked and no diagram drawn — and, the app drawing no
 * HTML, with the template comments a description is full of dropped (`descriptionMarkdown`) and
 * every other tag read as the words, images and breaks it shows (`descriptionHtml`). */
function DescriptionFold({ pr, body, author }: DescriptionFoldProps): ReactElement | null {
  const [open, setOpen] = useState(() => isDescriptionOpen(pr));
  const text = descriptionMarkdown(body);
  if (text === "") {
    return null;
  }
  const toggle = (): void => {
    setDescriptionOpen(pr, !open);
    setOpen(!open);
  };
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex w-fit cursor-pointer items-center gap-2 rounded-sm text-xs leading-4 text-text-muted outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-text-faint transition-transform",
            open && "rotate-90",
          )}
        />
        {descriptionLabel(author)}
      </button>
      {open && (
        <div className="ml-6 border-l border-border pl-3">
          <Markdown
            text={text}
            github={pr}
            descriptionHtml
            className="space-y-2 text-sm leading-relaxed text-foreground"
          />
          {descriptionCutShort(body) && (
            <p className="mt-2 text-xs text-text-faint">
              {"Cut short here. "}
              <GitHubLink href={pullRequestUrl(pr)}>The rest is on GitHub.</GitHubLink>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
