import { useMemo, type ComponentProps, type ReactElement } from "react";
import { ArrowRight, BookOpen } from "lucide-react";
import { pullRequestKey, type PullRequest } from "../../../shared/pull-request";
import { NO_DISCARDS } from "../../../shared/comment-discard";
import { orderedComments } from "@/lib/diff/comment-navigation";
import { NO_POSTING, pendingCount, unverifiedReason } from "@/lib/github-posting";
import {
  summaryModel,
  type SummaryLead,
  type SummaryModel,
  type SummaryVerdict,
} from "@/lib/summary";
import { readerFor } from "@/lib/github-connection";
import { identityFacts } from "@/lib/pull-request-facts";
import { refreshPullRequest } from "@/stores/pull-request-refresh";
import { usePullRequestFactsStore } from "@/stores/pull-request-facts";
import { activityView } from "@/lib/pull-request-activity";
import { descriptionView } from "@/lib/pull-request-description";
import { connectedLogin } from "../../../shared/github-posting";
import { usePullRequestFacts } from "@/lib/use-pull-request-facts";
import { editedSinceAt, leftOutAt } from "@/lib/left-out";
import type { FigureFiles } from "@/lib/document-figures";
import type { HeadSource } from "@/lib/head-files";
import type { ChapterLinks } from "@/lib/chapter-link";
import type { FindingLinks } from "@/lib/finding-link";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { ShortcutHint } from "@/components/ui/kbd";
import { BranchReReview } from "@/components/BranchReReview";
import { ChangeStats, DriftLine } from "@/components/ChangeFacts";
import { DocPageFrame, useDocumentProse, type DocumentProse } from "@/components/DocPage";
import { EditedSinceLine, LeftOutLine } from "@/components/LeftOutLine";
import { InlineProse, Markdown, type ProseLinks } from "@/components/Markdown";
import { PostReadyButton } from "@/components/PostingStatus";
import {
  readyToPostOffered,
  useOpenSubmitPanel,
  usePostingView,
  type PostingView,
} from "@/lib/use-posting-view";
import type { SessionId } from "../../../shared/session";
import { PullRequestActivity } from "@/components/PullRequestActivity";
import { PullRequestIdentity } from "@/components/PullRequestIdentity";
import { MovedRowHeld, PullRequestMovedLine } from "@/components/PullRequestMovedLine";
import { VerdictGlyph, verdictWord } from "@/components/StatusGlyph";
import { useGitHubStore } from "@/stores/github";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import type { PullRequestFacts } from "@/stores/pull-request-facts";
import type { MovedProgress, PullRequestMoved } from "@/lib/pull-request-moved";
import { FindingCounts, Findings } from "@/components/SummaryFindings";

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
  const githubStatus = useGitHubStore((state) => state.status);
  const canAskActivity = pr !== null && readerFor(githubStatus).kind !== "nobody";
  const prFacts = usePullRequestFacts(pr, canAskActivity);
  const postingView = usePostingView();
  const openSubmit = useOpenSubmitPanel();
  const submitFromBlock = submitFor(postingView, openSubmit);
  const openPage = useReviewStore((state) => state.openPage);

  const model = useSummaryModel({ overview, layers, comments, files, frozen });

  if (overview === null || model === null) {
    return null;
  }
  const diffStop = overviewModel.resumeLayerId ?? layers[0]?.id ?? null;
  const counts = files === null ? null : overviewModel;

  return (
    <DocPageFrame
      page="summary"
      banner={
        pr !== null && (
          <SummaryBanner
            pr={pr}
            agentTitle={overview.title}
            prFacts={prFacts}
            canAskActivity={canAskActivity}
            moved={moved}
            reviewedHead={reviewedHead}
            progress={progress}
            onSubmit={submitFromBlock}
          />
        )
      }
    >
      <h1 className="text-xl leading-8 font-medium text-foreground">{overview.title}</h1>
      {model.verdict !== null && (
        <VerdictBlock verdict={model.verdict} model={model} underPullRequest={pr !== null} />
      )}
      {model.lead !== null && (
        <LeadBlock
          lead={model.lead}
          onContinue={() => openPage("guide")}
          prose={{ filePaths, focusReference, figures, head, chapters, findings, pr }}
        />
      )}
      <SummaryDoors
        counts={counts}
        onGuide={() => openPage("guide")}
        onDiff={() => setActiveLayer(diffStop)}
      />
      {drift !== null && <DriftLine drift={drift} />}
      {drift !== null && pr === null && <BranchReReview />}
      <SummaryNotices />

      <Findings
        model={model}
        counted={model.verdict === null}
        postDoor={postDoorFor(postingView)}
        figures={figures}
      />
    </DocPageFrame>
  );
}

const SHORT_LINE_RULE = "short:line-clamp-2";

type VerdictBlockProps = {
  verdict: SummaryVerdict;
  model: SummaryModel;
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

type LeadProse = {
  filePaths: readonly string[];
  focusReference: ProseLinks["onSelect"];
  figures: FigureFiles;
  head: HeadSource | null;
  chapters: ChapterLinks;
  findings: FindingLinks;
  pr: PullRequest | null;
};

type LeadProps = { lead: SummaryLead; onContinue: () => void; prose: LeadProse };

function LeadBlock(props: LeadProps): ReactElement {
  return (
    <div
      className={cn(
        "mt-4 text-base leading-relaxed text-foreground short:mt-3",
        SHORT_LINE_RULE,
        props.prose.pr !== null && "short:hidden",
      )}
    >
      <Lead {...props} />
    </div>
  );
}

function submitFor(
  view: PostingView | null,
  openSubmit: (sessionId: SessionId) => void,
): (() => void) | null {
  return view?.canPostHere === true ? () => openSubmit(view.sessionId) : null;
}

function postDoorFor(view: PostingView | null): ReactElement | null {
  return view !== null && readyToPostOffered(view) ? <PostReadyButton view={view} /> : null;
}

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

type SummaryBannerProps = {
  pr: PullRequest;
  agentTitle: string;
  prFacts: PullRequestFacts | null;
  canAskActivity: boolean;
  moved: PullRequestMoved | null;
  reviewedHead: string | null;
  progress: MovedProgress;
  onSubmit: (() => void) | null;
};

function SummaryBanner({
  pr,
  agentTitle,
  prFacts,
  canAskActivity,
  moved,
  reviewedHead,
  progress,
  onSubmit,
}: SummaryBannerProps): ReactElement {
  const githubStatus = useGitHubStore((state) => state.status);
  const pendingDrafts = useReviewStore((state) => {
    const slicePosting = selectActiveSlice(state)?.posting;
    return slicePosting === undefined ? 0 : pendingCount(slicePosting);
  });
  const pendingChecked = useReviewStore((state) => {
    const slicePosting = selectActiveSlice(state)?.posting;
    return slicePosting === undefined || unverifiedReason(slicePosting) === null;
  });
  const sessionId = useReviewStore((state) => state.activeSessionId);
  const readerRefresh = usePullRequestFactsStore(
    (state) => state.readerRefreshes[pullRequestKey(pr)] ?? null,
  );
  const info = prFacts?.info ?? null;
  const loaded = info?.phase === "loaded" ? info.value : null;
  const movedLine =
    moved !== null && reviewedHead !== null ? (
      <PullRequestMovedLine
        pr={pr}
        moved={moved}
        reviewedHead={reviewedHead}
        title={loaded?.title ?? ""}
        author={loaded === null ? null : loaded.author}
      />
    ) : (
      progress === "awaited" && <MovedRowHeld />
    );
  return (
    <PullRequestIdentity
      pr={pr}
      agentTitle={agentTitle}
      facts={identityFacts(info, readerFor(githubStatus), pr)}
      pending={{ count: pendingDrafts, checked: pendingChecked, onSubmit }}
      refresh={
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
      moved={movedLine}
      activity={
        <PullRequestActivity
          pr={pr}
          view={activityView(prFacts?.activity ?? null, canAskActivity)}
          reviewedHead={reviewedHead}
          me={connectedLogin(githubStatus)}
          description={descriptionView(info, canAskActivity)}
        />
      }
    />
  );
}

type SummaryModelInput = Pick<
  DocumentProse,
  "overview" | "layers" | "comments" | "files" | "frozen"
>;

function useSummaryModel({
  overview,
  layers,
  comments,
  files,
  frozen,
}: SummaryModelInput): SummaryModel | null {
  const discards = useReviewStore((state) => selectActiveSlice(state)?.discards ?? NO_DISCARDS);
  const posting = useReviewStore((state) => selectActiveSlice(state)?.posting ?? NO_POSTING);
  const entries = useMemo(
    () => orderedComments(files ?? [], comments, frozen),
    [files, comments, frozen],
  );
  return useMemo(
    () =>
      overview === null ? null : summaryModel({ overview, entries, layers, discards, posting }),
    [overview, entries, layers, discards, posting],
  );
}

type SummaryDoorsProps = {
  counts: ComponentProps<typeof ChangeStats>["counts"];
  onGuide: () => void;
  onDiff: () => void;
};

function SummaryDoors({ counts, onGuide, onDiff }: SummaryDoorsProps): ReactElement {
  return (
    <ChangeStats className="mt-4 short:mt-3" counts={counts}>
      <TooltipHint content={<ShortcutHint id="guide.toggle" />} side="bottom" align="center">
        <Button variant="outline" size="sm" onClick={onGuide}>
          <BookOpen aria-hidden="true" data-icon="inline-start" />
          Read the guide
        </Button>
      </TooltipHint>
      <Button variant="outline" size="sm" onClick={onDiff}>
        Review the diff
        <ArrowRight aria-hidden="true" data-icon="inline-end" />
      </Button>
    </ChangeStats>
  );
}

function SummaryNotices(): ReactElement {
  const leftOut = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.leftOut ?? null,
  );
  const digest = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.digest ?? null);
  const leftOutHere = leftOutAt("summary", leftOut, true);
  const editedHere = editedSinceAt("summary", digest, true);
  return (
    <>
      {leftOutHere !== null && <LeftOutLine leftOut={leftOutHere} place="summary" />}
      {editedHere && <EditedSinceLine place="summary" />}
    </>
  );
}
