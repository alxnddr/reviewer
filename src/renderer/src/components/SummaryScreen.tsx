import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  History,
} from "lucide-react";
import type { PullRequest } from "../../../shared/pull-request";
import { NO_DISCARDS } from "../../../shared/comment-discard";
import { DISCARD_NOTE_MAX } from "../../../shared/review-progress";
import { countLabel } from "../../../shared/plural";
import type { PlainRun } from "../../../shared/markdown";
import { orderedComments } from "@/lib/diff/comment-navigation";
import { NO_POSTING, pendingCount, unverifiedReason } from "@/lib/github-posting";
import {
  bodyAfterClaim,
  countPhrase,
  groupTitle,
  rowToFollow,
  summaryModel,
  type SummaryLead,
  type SummaryModel,
  type SummaryRow,
  type SummaryVerdict,
} from "@/lib/summary";
import { readerFor } from "@/lib/github-connection";
import { identityFacts } from "@/lib/pull-request-facts";
import { refreshPullRequest } from "@/lib/pull-request-refresh";
import { factsKey, usePullRequestFactsStore } from "@/stores/pull-request-facts";
import { activityView, descriptionView } from "@/lib/pull-request-activity";
import { connectedLogin } from "../../../shared/github-posting";
import { usePullRequestFacts } from "@/lib/use-pull-request-facts";
import { editedSinceAt, leftOutAt } from "@/lib/left-out";
import type { FigureFiles } from "@/lib/document-figures";
import type { HeadSource } from "@/lib/head-files";
import type { ChapterLinks } from "@/lib/chapter-link";
import type { FindingLinks } from "@/lib/finding-link";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { TooltipHint } from "@/components/ui/tooltip";
import { ShortcutHint } from "@/components/ui/kbd";
import { BranchReReview } from "@/components/BranchRows";
import { ChangeStats, DriftLine } from "@/components/ChangeFacts";
import { CommentBody } from "@/components/CommentBody";
import { CommentEvidence } from "@/components/CommentEvidence";
import { CommentMark } from "@/components/CommentMark";
import { CommentPostable } from "@/components/CommentPostable";
import { DocPageFrame, useDocumentProse } from "@/components/DocPage";
import { FindingSlice } from "@/components/document/FindingSlice";
import { EditedSinceLine, LeftOutLine } from "@/components/LeftOutLine";
import { InlineProse, Markdown, type ProseLinks } from "@/components/Markdown";
import { OpenCommentOnGitHubButton } from "@/components/OpenOnGitHub";
import {
  PostReadyButton,
  readyToPostOffered,
  useOpenSubmitPanel,
  usePostingView,
} from "@/components/PostSheet";
import { PullRequestActivity } from "@/components/PullRequestActivity";
import { PullRequestIdentity } from "@/components/PullRequestIdentity";
import { MovedRowHeld, PullRequestMovedLine } from "@/components/PullRequestMovedLine";
import { SeverityGlyph, VerdictGlyph, verdictWord } from "@/components/StatusGlyph";
import { useGitHubStore } from "@/stores/github";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { NO_OPEN_FINDINGS } from "@/stores/review/slice-factory";

// The Summary: the page a review opens on, and the one that answers the reader's first three
// questions before they read a word of prose — which change this is, whether it can land, and
// what the review found. Top to bottom: the pull request's block (for a review of one), the
// agent's title, the author's verdict with the count of findings per severity and the author's
// one-line reason for it (`because`), the author's one line on what the change does (`about`, or
// for a review written before the key, the paragraph the overview opens with), the shape of the
// change with the two ways on (Read the guide, Review the diff), and then the findings
// themselves, grouped by severity.
//
// It took the first screen from the overview (now the Guide, one move away), which listed no
// finding at all: a reader had to open the diff, or the rail's folded Comments list, to learn
// whether there was anything wrong. Here a finding is a plain row — its claim
// on one line, its tag, and where it is — that opens in place into the card the diff draws for
// it, built from the same pieces (`CommentBody`, `CommentPostable`, `CommentEvidence`), so
// reading, discarding and posting a finding never needs the diff. Open in
// diff is there for the code, and it is a door that already existed (`openLayerComment`, or
// `focusComment` for a finding no chapter claims), never a third.
//
// What is deliberately not on it: a chapter index, a coverage figure or a layer count (the rail
// says those beside the layers, and the Guide's sections are the chapters), a `·` between
// headline items, a floating Back (history is the title bar's), a submit control (the app never
// submits), and a way to write a `postable` (the agent's or nobody's). A posted finding dims in
// place; a discarded one dims and sinks to Discarded under the groups, because this page is where
// the reader triages (`lib/summary.ts`): Discard and Add note… sit at the foot of an open finding.
//
// Every number on it is measured here, against the comments, the discards and the loaded diff: the
// artifact's prose is never asked to state a count it would then have to keep in sync.
//
// **In a small window** — 800×500 is the smallest the app allows, and with the rail open the
// column is under 500px wide — what the first screen holds depends on what stands above the
// findings. Each number below is how far the first finding's row ends above the bottom of the
// 460 px scroller, measured in the preview scene named beside it (`dev/preview.ts`,
// `dev/preview-activity.ts`). A number belongs to its scene, not to every review that looks
// like it: a scene added later with a taller head needs measuring on its own.
//
// - For a review of a local branch, the rule is that the title, the verdict with its counts and
//   the first finding are on the first screen, with both keys at their two-line limit too. The
//   tightest local scenes, `summary-focused`, `summary-open`, `summary-slices` and
//   `summary-ten`, leave 81 px under the first row.
// - Under a pull request's block, the first finding is on the first screen in the usual case: the
//   description folded, no callout that the pull request moved past the reviewed commit, and no
//   "branch is now at" drift line under the stat row. The row ends 99 px clear under the bare
//   block (`summary-pr`), 41 with the activity strip of checks, reviewers and conversations
//   (`overview-pr-activity-threads` less its drift line), and 16 with the strip and the pending
//   line (`overview-pr-activity-everything` less its callout and drift line).
// - Three things push the findings down, and nothing further gives way for them. The drift line,
//   drawn under the stat row and outside the block, takes 26 px: the row ends 15 px clear beside
//   the strip (`overview-pr-activity-threads`) and 10 px past the screen beside the strip and the
//   pending line (`overview-pr-activity-everything` less its callout). The moved callout, inside
//   the block, leaves the row 45 px clear over a strip with no pending line
//   (`overview-pr-moved-ahead`), and puts it 38 px past beside the strip and the pending line,
//   where the Findings heading is still 34 px clear (`overview-pr-activity-everything`). A
//   description the reader opened takes the Findings heading off the screen too, in each
//   `overview-pr-activity-*` scene it was opened in.
//
// The callout says the review is stale, which outranks any one finding, and the description and
// the drift line are what the reader asked for or needs; what stays on the page with them —
// the title, the verdict, the counts, the stat row with its two doors — is the page's answer,
// and is not squeezed. A short window already halves the space that sets the block apart from
// the review's title (`short:mb-4 short:pb-3` in `PullRequestIdentity.tsx`: 56 px to 28); the
// 12 px gaps between the block's own lines stay, because without them its lines read as one.
//
// What a short window costs, under the `short` variant (`index.css`): the frame's top inset and
// the gaps between the header's parts tighten, and the two sentences under the title — the
// verdict's reason (`because`) and the lead — stop after two lines each (`SHORT_LINE_RULE`); the
// rest of each needs a taller window. One lead is the exception: for a review written before
// `about`, the lead is the body's opening paragraph, and its end is also on Read the guide, right
// under it, because the Guide opens with that paragraph. An `about` and a `because` are drawn on
// this page alone, so their clamped ends are seen only in a taller window. Under a pull request's
// block both keys are hidden: that is the price of the first finding staying on the first screen
// in the cases above (`overview-pr-activity-threads`, with the strip and the drift line, ends its
// first row 15 px clear with neither drawn), and the block already says which change this is
// (GitHub's title, the author's description one click open). The stat row wraps its doors under the counts rather than shrinking them. Across the
// width, a row's two lines each give up their end (`FindingRow`).

export function SummaryScreen(): ReactElement | null {
  const {
    overview,
    layers,
    comments,
    files,
    frozen,
    overviewModel,
    filePaths,
    figures,
    head,
    chapters,
    findings,
    pr,
    reviewedHead,
    moved,
    progress,
    drift,
    setActiveLayer,
    focusReference,
  } = useDocumentProse();
  const discards = useReviewStore((state) => selectActiveSlice(state)?.discards ?? NO_DISCARDS);
  const posting = useReviewStore((state) => selectActiveSlice(state)?.posting ?? NO_POSTING);
  const openFindings = useReviewStore(
    (state) => selectActiveSlice(state)?.openFindings ?? NO_OPEN_FINDINGS,
  );
  const focusedId = useReviewStore((state) => selectActiveSlice(state)?.activeCommentId ?? null);
  // What the open left out of a file another build of rvw wrote, and whether a sealed folder was
  // edited since: on the origin because a relaunch reopens the session without reading the file.
  const leftOut = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.leftOut ?? null,
  );
  const digest = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.digest ?? null);
  // What the session last heard about the drafts the reader left on the pull request — each a
  // value, so the pull request block repaints only when one changes.
  const pendingDrafts = useReviewStore((state) => {
    const slicePosting = selectActiveSlice(state)?.posting;
    return slicePosting === undefined ? 0 : pendingCount(slicePosting);
  });
  const pendingChecked = useReviewStore((state) => {
    const slicePosting = selectActiveSlice(state)?.posting;
    return slicePosting === undefined || unverifiedReason(slicePosting) === null;
  });
  // What GitHub says of the pull request, and who it was asked as — for the block's second line,
  // and, while someone is signed in to ask as, what is happening on it (`PullRequestActivity`).
  const githubStatus = useGitHubStore((state) => state.status);
  const canAskActivity = pr !== null && readerFor(githubStatus).kind !== "nobody";
  const prFacts = usePullRequestFacts(pr, canAskActivity);
  const sessionId = useReviewStore((state) => state.activeSessionId);
  const readerRefresh = usePullRequestFactsStore((state) =>
    pr === null ? null : (state.readerRefreshes[factsKey(pr)] ?? null),
  );
  // The Ready group, for the Findings heading's door: the same view the rail's foot and the sheet
  // read, so the three cannot count differently.
  const postingView = usePostingView();
  const openSubmit = useOpenSubmitPanel();
  const submitFromBlock =
    postingView?.canPostHere === true ? () => openSubmit(postingView.sessionId) : null;
  const openPage = useReviewStore((state) => state.openPage);

  // The findings in diff order over the whole loaded diff — the rail's own order — before the
  // model groups them; with no diff yet every comment is unplaced and keeps its path order.
  const entries = useMemo(
    () => orderedComments(files ?? [], comments, frozen),
    [files, comments, frozen],
  );
  const model = useMemo(
    () =>
      overview === null ? null : summaryModel({ overview, entries, layers, discards, posting }),
    [overview, entries, layers, discards, posting],
  );

  if (overview === null || model === null) {
    return null;
  }
  // The line's place is `lib/left-out.ts`'s to decide: here for a review with an overview, which
  // this one is; the rail draws it for a review without one (`ReviewRail`).
  const leftOutHere = leftOutAt("summary", leftOut, true);
  const editedHere = editedSinceAt("summary", digest, true);
  // Review the diff goes where the Guide's island would: the first chapter with something unread,
  // else the first chapter, else — a review with no layers — the full diff.
  const diffStop = overviewModel.resumeLayerId ?? layers[0]?.id ?? null;
  const counts = files === null ? null : overviewModel;
  const postDoor =
    postingView !== null && readyToPostOffered(postingView) ? (
      <PostReadyButton view={postingView} />
    ) : null;

  return (
    <DocPageFrame
      page="summary"
      banner={
        pr !== null && (
          <PullRequestIdentity
            pr={pr}
            agentTitle={overview.title}
            facts={identityFacts(prFacts?.info ?? null, readerFor(githubStatus), pr)}
            pending={{ count: pendingDrafts, checked: pendingChecked, onSubmit: submitFromBlock }}
            refresh={
              // Shown with nobody to ask as only to keep a failed press's line on screen.
              canAskActivity || readerRefresh !== null
                ? {
                    state: readerRefresh,
                    onRefresh: () => {
                      if (sessionId !== null) {
                        void refreshPullRequest(sessionId);
                      }
                    },
                  }
                : null
            }
            moved={
              moved !== null && reviewedHead !== null ? (
                <PullRequestMovedLine
                  pr={pr}
                  moved={moved}
                  reviewedHead={reviewedHead}
                  title={prFacts?.info.phase === "loaded" ? prFacts.info.value.title : ""}
                  author={prFacts?.info.phase === "loaded" ? prFacts.info.value.author : null}
                />
              ) : (
                // GitHub says the head moved and the compare that words it is on its way: the
                // callout's row is held, so the title does not drop when it lands.
                progress === "awaited" && <MovedRowHeld />
              )
            }
            activity={
              <PullRequestActivity
                pr={pr}
                view={activityView(prFacts?.activity ?? null, canAskActivity)}
                reviewedHead={reviewedHead}
                me={connectedLogin(githubStatus)}
                description={descriptionView(prFacts?.info ?? null, canAskActivity)}
              />
            }
          />
        )
      }
    >
      <h1 className="text-xl leading-8 font-medium text-foreground">{overview.title}</h1>
      {model.verdict !== null && (
        <VerdictBlock verdict={model.verdict} model={model} underPullRequest={pr !== null} />
      )}
      {model.lead !== null && (
        <div
          className={cn(
            "mt-4 text-base leading-relaxed text-foreground short:mt-3",
            SHORT_LINE_RULE,
            pr !== null && "short:hidden",
          )}
        >
          <Lead
            lead={model.lead}
            onContinue={() => openPage("guide")}
            prose={{ filePaths, focusReference, figures, head, chapters, findings, pr }}
          />
        </div>
      )}
      <ChangeStats className="mt-4 short:mt-3" counts={counts}>
        <TooltipHint content={<ShortcutHint id="guide.toggle" />} side="bottom" align="center">
          <Button variant="outline" size="sm" onClick={() => openPage("guide")}>
            <BookOpen aria-hidden="true" data-icon="inline-start" />
            Read the guide
          </Button>
        </TooltipHint>
        <Button variant="outline" size="sm" onClick={() => setActiveLayer(diffStop)}>
          Review the diff
          <ArrowRight aria-hidden="true" data-icon="inline-end" />
        </Button>
      </ChangeStats>
      {drift !== null && <DriftLine drift={drift} />}
      {drift !== null && pr === null && <BranchReReview />}
      {/* A file another build of rvw wrote opened without what this build cannot read, and this
          says so on the page the review opens on (`lib/left-out.ts`). The field names are code
          because they are the file's own words. */}
      {leftOutHere !== null && <LeftOutLine leftOut={leftOutHere} place="summary" />}
      {editedHere && <EditedSinceLine place="summary" />}

      <Findings
        model={model}
        counted={model.verdict === null}
        postDoor={postDoor}
        openFindings={openFindings}
        focusedId={focusedId}
        figures={figures}
      />
    </DocPageFrame>
  );
}

/** The rule the two lines under the title keep in a short window: at most two lines each — the
 * reason under the verdict, and the lead. The rest of each needs a taller window, but for a lead
 * that is the body's opening paragraph, which the Guide opens with. Under a pull request's block
 * both go (`SummaryScreen.tsx`'s header). */
const SHORT_LINE_RULE = "short:line-clamp-2";

/** The author's verdict beside what the review found, counted by severity, then the author's
 * reason on a line of its own, hung under the word. The verdict is the one thing on the page the
 * app did not measure, so it sits with the counts that let a reader check it: "caution" over one
 * blocking finding reads differently from "caution" over none. */
type VerdictBlockProps = {
  verdict: SummaryVerdict;
  model: SummaryModel;
  /** Whether a pull request's block is above: in a short window the reason gives way to it. */
  underPullRequest: boolean;
};

function VerdictBlock({ verdict, model, underPullRequest }: VerdictBlockProps): ReactElement {
  return (
    <div
      data-verdict-block
      className="mt-5 rounded-xl border border-border/60 bg-muted/50 px-4 py-3 short:mt-3 short:py-2"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="flex items-center gap-2">
          <VerdictGlyph verdict={verdict.verdict} size={16} />
          <span data-verdict-word className="text-base leading-6 font-semibold text-foreground">
            {verdictWord(verdict.verdict)}
          </span>
        </span>
        <FindingCounts model={model} />
      </div>
      {verdict.because !== null && (
        <p
          className={cn(
            "mt-0.5 pl-6 text-base leading-6 text-foreground",
            SHORT_LINE_RULE,
            underPullRequest && "short:hidden",
          )}
        >
          <InlineProse text={verdict.because} />
        </p>
      )}
    </div>
  );
}

/** What a document-tier lead needs to draw as the Guide draws it. */
type LeadProse = {
  filePaths: readonly string[];
  focusReference: ProseLinks["onSelect"];
  figures: FigureFiles;
  head: HeadSource | null;
  chapters: ChapterLinks;
  findings: FindingLinks;
  pr: PullRequest | null;
};

/** The lead's words. `about` is the author's one line, drawn as comment-tier inline markdown, and
 * nothing follows it: it is not the Guide's opening, so "Continue in the guide" would promise a
 * continuation that is not there, and Read the guide is on the next line. The body's opening
 * paragraph, for a review written before `about`, is drawn by the Guide's renderer so a reference
 * or a code span in it works as it does there, and goes on into the Guide, where the rest of it
 * is. */
type LeadProps = { lead: SummaryLead; onContinue: () => void; prose: LeadProse };

function Lead({ lead, onContinue, prose }: LeadProps): ReactElement {
  switch (lead.kind) {
    case "about":
      return <InlineProse text={lead.text} />;
    case "opening":
      return (
        <>
          <Markdown
            text={lead.text}
            links={{ paths: prose.filePaths, onSelect: prose.focusReference }}
            tier="document"
            figures={prose.figures}
            head={prose.head}
            chapters={prose.chapters}
            findings={prose.findings}
            github={prose.pr}
            className="inline [&>p]:inline"
          />{" "}
          <Button
            variant="link"
            className="h-auto p-0 align-baseline text-base"
            onClick={onContinue}
          >
            Continue in the guide
          </Button>
        </>
      );
  }
}

/** How many findings, per severity in words, or the plain total for a review whose
 * findings carry none — a "7 not ranked" would be a category the author never used. */
function FindingCounts({ model }: { model: SummaryModel }): ReactElement {
  const counts = "text-sm text-muted-foreground tabular-nums";
  if (model.total === 0) {
    return <span className={counts}>No findings</span>;
  }
  if (!model.ranked) {
    return <span className={counts}>{countLabel(model.total, "finding")}</span>;
  }
  return (
    <span data-finding-counts className={cn("flex flex-wrap gap-x-3", counts)}>
      {model.counts.map((count) => (
        <span key={count.severity} className="flex items-center gap-1.5">
          <SeverityGlyph severity={count.severity} className="text-muted-foreground" />
          <span>{countPhrase(count)}</span>
        </span>
      ))}
    </span>
  );
}

type FindingsProps = {
  model: SummaryModel;
  /** Whether the counts sit on this heading: they do when there is no verdict block to hold
   * them. */
  counted: boolean;
  postDoor: ReactElement | null;
  openFindings: ReadonlySet<string>;
  /** The row `N`/`P` stand on — the session's focused comment — or null. */
  focusedId: string | null;
  /** The diff an open row's lines are cut from. */
  figures: FigureFiles;
};

/** The DOM id of a row's header, for the scroll that follows the focus. A comment id is data, so
 * it is looked up with `getElementById`, never a selector (`dom-ids.test.ts`). */
function findingRowDomId(commentId: string): string {
  return `summary-finding-${commentId}`;
}

/** The findings, under one heading. Ranked, a group per severity under its own small heading;
 * unranked, one list with none; none at all, one quiet line. */
function Findings({
  model,
  counted,
  postDoor,
  openFindings,
  focusedId,
  figures,
}: FindingsProps): ReactElement {
  // The postable's editor open on one row, if any: one at a time, as in the diff
  // (`DiffCommentSlots`). The page's own state, not the session's — an editor closed by leaving
  // the page loses nothing it had not saved, and is no height a return has to match.
  const [editing, setEditing] = useState<string | null>(null);
  // The focused row follows `N`/`P` into view, the rail's comment list's way — only when the
  // focus moves while the page is up, never on the mount (`rowToFollow`): the mount is the page
  // frame's to place, at the position its return names.
  // `useScrollIntoViewById` scrolls on its first run, which is the mount, so the decision is made
  // here, against the focus this page last saw.
  const seenFocus = useRef(focusedId);
  useLayoutEffect(() => {
    const follow = rowToFollow(seenFocus.current, focusedId);
    seenFocus.current = focusedId;
    if (follow !== null) {
      document.getElementById(findingRowDomId(follow))?.scrollIntoView({ block: "nearest" });
    }
  }, [focusedId]);
  // The keyboard's focus goes with the row's when it was already on a row: a reader who
  // clicked one and then walked with `N` presses ⏎ on the row the mark is on, not the row
  // they clicked. Only from a row — focus in a field or on another control is left where it is.
  useLayoutEffect(() => {
    const here = document.activeElement;
    if (
      focusedId === null ||
      !(here instanceof HTMLElement) ||
      here.dataset.findingRow === undefined
    ) {
      return;
    }
    const row = document.getElementById(findingRowDomId(focusedId));
    if (row !== null && row !== here) {
      row.focus({ preventScroll: true });
    }
  }, [focusedId]);
  const rowProps = {
    openFindings,
    focusedId,
    figures,
    editing,
    onEditing: setEditing,
  };
  return (
    <section aria-labelledby="summary-findings" className="mt-10 short:mt-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="summary-findings" className="text-base font-medium text-foreground">
          Findings
        </h2>
        {counted && model.total > 0 && <FindingCounts model={model} />}
        <span className="ml-auto flex items-center gap-3">
          {/* The rail's own wording and tally: the plain count until anything is discarded,
              then what is left. */}
          {model.open !== model.total && (
            <span className="text-sm text-text-muted tabular-nums">
              {`${model.open} of ${model.total} open`}
            </span>
          )}
          {postDoor}
        </span>
      </div>
      {model.total === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-border px-4 py-3 text-sm text-text-muted">
          No findings in this review.
        </p>
      ) : (
        <>
          {model.groups.map((group, index) => (
            <FindingGroup
              key={group.severity}
              first={index === 0}
              heading={
                model.ranked && (
                  <>
                    <SeverityGlyph severity={group.severity} />
                    <h3 className="text-xs font-medium text-muted-foreground">
                      {groupTitle(group.severity)}
                    </h3>
                  </>
                )
              }
              rows={group.rows}
              {...rowProps}
            />
          ))}
          {model.discarded.length > 0 && (
            <FindingGroup
              first={model.groups.length === 0}
              heading={
                <>
                  <CircleSlash aria-hidden="true" className="size-3 text-text-faint" />
                  <h3 className="text-xs font-medium text-muted-foreground">Discarded</h3>
                </>
              }
              rows={model.discarded}
              {...rowProps}
            />
          )}
        </>
      )}
    </section>
  );
}

type FindingGroupProps = {
  first: boolean;
  /** The group's glyph and title, or false for the one unheaded list of an unranked review. */
  heading: ReactNode;
  rows: readonly SummaryRow[];
  openFindings: ReadonlySet<string>;
  focusedId: string | null;
  figures: FigureFiles;
  editing: string | null;
  onEditing: (commentId: string | null) => void;
};

function FindingGroup({
  first,
  heading,
  rows,
  openFindings,
  focusedId,
  figures,
  editing,
  onEditing,
}: FindingGroupProps): ReactElement {
  return (
    <div className={cn(first ? "mt-5" : "mt-4", "short:mt-2")}>
      {heading !== false && (
        <div className="flex items-center gap-1.5 pb-1">
          {heading}
          <span className="text-xs text-text-faint tabular-nums">{rows.length}</span>
        </div>
      )}
      <ul className="divide-y divide-border/60">
        {rows.map((row) => (
          <FindingRow
            key={row.comment.id}
            row={row}
            open={openFindings.has(row.comment.id)}
            focused={focusedId === row.comment.id}
            figures={figures}
            editingPostable={editing === row.comment.id}
            onEditing={onEditing}
          />
        ))}
      </ul>
    </div>
  );
}

type FindingRowProps = {
  row: SummaryRow;
  open: boolean;
  focused: boolean;
  figures: FigureFiles;
  editingPostable: boolean;
  onEditing: (commentId: string | null) => void;
};

/** One finding: a row that opens in place. Takes its row and reads only the store's verbs, by
 * the rail's rule (rows take props).
 *
 * **The header** is the row's one button: a click opens or shuts it and makes it the focused
 * row, and so does Tab onto it — the focus is the session's (`activeCommentId`), so `N`/`P`
 * walk on from wherever the reader last pointed, by key or by hand. The focused row wears the
 * kit's focus shape (an accent edge inside a soft halo, the jumped-to card's own) whether or not
 * the pointer is near it, which is what makes `N` legible on a page with no counter.
 *
 * Closed, the claim is one line and gives up its end before anything else gives up room; open,
 * it is the whole claim, wrapped, and the body under it drops the one block the header says in
 * full, wherever it stands (`bodyAfterClaim`: after a rule or an empty fence too, which stay), so
 * the sentence is said once. Under the claim, the place and the tag, one quiet line.
 *
 * **Open**, it is the diff card's own pieces in the card's order — the body, the lines it is
 * about (`FindingSlice`, whose header is the way into the diff), the text for the author with
 * every way it leaves (`CommentPostable`: Post, Copy, Copy & open on GitHub, the posting state
 * and its failure line, by the card's own rules, all read from the store), the evidence, then
 * Discard and Add note… (or, once discarded, the note and Restore) and — on a review of a pull
 * request, for a finding with no text
 * for the author — the card's pull request glyph. A finding whose anchor no longer places draws
 * the card's Outdated line and no lines, and keeps an Open in diff of its own at the end, since
 * it has no slice header to carry one. */
// Memoised: a focus move or an opened row changes the props of one or two rows, not the page's.
const FindingRow = memo(function FindingRow({
  row,
  open,
  focused,
  figures,
  editingPostable,
  onEditing,
}: FindingRowProps): ReactElement {
  const onEditPostable = (editingNow: boolean): void =>
    onEditing(editingNow ? row.comment.id : null);
  const toggleFinding = useReviewStore((state) => state.toggleFinding);
  const focusFinding = useReviewStore((state) => state.focusFinding);
  const openLayerComment = useReviewStore((state) => state.openLayerComment);
  const focusComment = useReviewStore((state) => state.focusComment);
  const editComment = useReviewStore((state) => state.editComment);
  const { comment } = row;
  const rest = useMemo(() => (open ? bodyAfterClaim(comment.body) : null), [open, comment.body]);
  // Discarded or sent, the row goes quiet — never struck through — and full ink is one hover away.
  const quiet = row.discard !== null || row.posted !== null;
  const Chevron = open ? ChevronDown : ChevronRight;
  const openInDiff = (): void => {
    if (row.layerId === null) {
      focusComment(comment.id);
    } else {
      openLayerComment(row.layerId, comment.id);
    }
  };
  return (
    <li
      className={cn(
        "transition-opacity",
        quiet && "opacity-55 hover:opacity-100 focus-within:opacity-100",
      )}
    >
      <button
        type="button"
        id={findingRowDomId(comment.id)}
        data-finding-row=""
        aria-expanded={open}
        // The row `N`/`P` stand on, for assistive technology as the ring is for the eye.
        aria-current={focused ? "true" : undefined}
        onClick={() => {
          focusFinding(comment.id);
          toggleFinding(comment.id);
        }}
        onFocus={() => focusFinding(comment.id)}
        className={cn(
          // Bled out past the column so the claim stays flush with the Findings heading.
          "group -mx-3 flex w-[calc(100%+1.5rem)] min-w-0 items-start gap-3 rounded-md px-3 py-1.5 text-left outline-none hover:bg-foreground/5",
          focused && "bg-foreground/5 ring-1 ring-primary ring-inset",
        )}
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              "text-[15px]/6 text-foreground",
              open ? "font-medium break-words" : "truncate",
            )}
          >
            <Claim runs={row.claim} />
          </span>
          <RowPlace row={row} />
        </span>
        {/* In the claim's 24px line, so they stay on its first line when an open row wraps it. */}
        <span className="flex h-6 shrink-0 items-center gap-3">
          <RowState row={row} />
          <Chevron
            aria-hidden="true"
            className={cn(
              "size-4 text-text-faint",
              !open &&
                !focused &&
                "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
            )}
          />
        </span>
      </button>
      {open && (
        <div className="space-y-3 pt-2 pb-5">
          {row.outdated && (
            // The card's own Outdated line: the anchor no longer places, so there are no lines
            // to show here and Open in diff lands on the file.
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <History aria-hidden="true" className="size-3 shrink-0 text-warning" />
              Outdated
            </p>
          )}
          {rest !== null && <CommentBody body={rest} />}
          {!row.outdated && <FindingSlice files={figures} anchor={comment} onOpen={openInDiff} />}
          {(comment.postable !== undefined || comment.evidence !== undefined) && (
            <div className="divide-y divide-border-strong overflow-hidden rounded-lg border border-border-strong bg-comment-surface empty:hidden">
              <CommentPostable
                comment={comment}
                editing={editingPostable}
                onEdit={() => onEditPostable(true)}
                onSave={(postable) => {
                  editComment(comment.id, "postable", postable);
                  onEditPostable(false);
                }}
                onCancel={() => onEditPostable(false)}
              />
              {comment.evidence !== undefined && <CommentEvidence evidence={comment.evidence} />}
            </div>
          )}
          <TriageFoot row={row}>
            <OpenCommentOnGitHubButton
              comment={comment}
              className="text-text-muted hover:bg-foreground/10 hover:text-foreground dark:hover:bg-foreground/10"
            />
            {row.outdated && (
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto text-primary"
                onClick={openInDiff}
              >
                Open in diff
                <ArrowRight aria-hidden="true" data-icon="inline-end" />
              </Button>
            )}
          </TriageFoot>
        </div>
      )}
    </li>
  );
});

/** Triage where reading ends. A kept finding offers Discard and Add note…; a discarded one says so,
 * with its note, and offers Restore and the note's editor. Discarding makes this the focused
 * finding first, so it folds into Discarded and the next kept one opens in its place. */
function TriageFoot({ row, children }: { row: SummaryRow; children: ReactNode }): ReactElement {
  const focusFinding = useReviewStore((state) => state.focusFinding);
  const discardFinding = useReviewStore((state) => state.discardFinding);
  const setCommentDiscard = useReviewStore((state) => state.setCommentDiscard);
  const [editingNote, setEditingNote] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const { comment, discard } = row;
  const discardWith = (note: string | null): void => {
    setEditingNote(false);
    focusFinding(comment.id);
    discardFinding(comment.id, note);
  };
  const noteLabel = discard?.note == null ? "Add note…" : "Edit note…";
  return (
    <div className="space-y-2">
      <CommentMark discard={discard} />
      <div className="flex items-center gap-2">
        {discard === null ? (
          <Button
            variant="outline"
            size="sm"
            className="font-normal"
            // With the note's editor open, Discard keeps what was typed there.
            onClick={() => discardWith(noteRef.current?.value ?? null)}
          >
            Discard
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="font-normal"
            onClick={() => {
              setEditingNote(false);
              setCommentDiscard(comment.id, null);
            }}
          >
            Restore
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="font-normal text-text-muted"
          aria-expanded={editingNote}
          onClick={() => setEditingNote((was) => !was)}
        >
          {noteLabel}
        </Button>
        {children}
      </div>
      {editingNote && (
        <NoteEditor
          textareaRef={noteRef}
          initialText={discard?.note ?? ""}
          saveLabel={discard === null ? "Discard with note" : "Save"}
          onSave={discardWith}
          onCancel={() => setEditingNote(false)}
        />
      )}
    </div>
  );
}

/** The note for the agent: saved with ⌘⏎ or Save, dropped with Esc or Cancel. Uncontrolled, so a
 * keystroke re-renders nothing above it. */
function NoteEditor({
  textareaRef,
  initialText,
  saveLabel,
  onSave,
  onCancel,
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  initialText: string;
  saveLabel: string;
  onSave: (note: string) => void;
  onCancel: () => void;
}): ReactElement {
  const save = (): void => onSave(textareaRef.current?.value ?? "");
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    textarea?.focus();
    textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
  }, [textareaRef]);
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        ref={textareaRef}
        defaultValue={initialText}
        maxLength={DISCARD_NOTE_MAX}
        rows={2}
        aria-label="Note for the agent"
        placeholder="Why this is not worth acting on — the agent reads it before its next review"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            save();
          }
        }}
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" onClick={save}>
          {saveLabel}
        </Button>
      </div>
    </div>
  );
}

/** The finding's second line: where it is, then its tag when it has one, in one quiet ink. */
function RowPlace({ row }: { row: SummaryRow }): ReactElement {
  const { tag } = row.comment;
  return (
    <span className="flex min-w-0 gap-x-3 text-xs leading-4 text-muted-foreground">
      <TooltipHint content={row.location} side="bottom" align="start">
        <span className="min-w-0 truncate font-mono">{row.place}</span>
      </TooltipHint>
      {tag !== undefined && <span className="min-w-0 truncate">{tag}</span>}
    </span>
  );
}

/** What has become of a finding, in grey at the row's end: where it stands on GitHub once it has
 * gone there, else whether the reader discarded it. Words the card uses for the same states, so the row and the
 * card cannot describe one finding two ways. */
function RowState({ row }: { row: SummaryRow }): ReactElement | null {
  switch (row.posted) {
    case "pending":
      return <span className="text-xs text-text-muted">Pending on GitHub</span>;
    case "submitted":
      return <span className="text-xs text-text-muted">Submitted on GitHub</span>;
    case null:
      return row.discard === null ? null : (
        <span className="text-xs text-text-muted">Discarded</span>
      );
  }
}

/** A claim's words, code runs set mono — the `<Finding>` card's and the rail's reading. */
function Claim({ runs }: { runs: readonly PlainRun[] }): ReactElement {
  return (
    <>
      {runs.map((run, index) =>
        run.code ? (
          <code key={index} className="font-mono text-[0.92em]">
            {run.text}
          </code>
        ) : (
          <span key={index}>{run.text}</span>
        ),
      )}
    </>
  );
}
