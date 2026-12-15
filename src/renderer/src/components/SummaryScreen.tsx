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
import { BranchReReview } from "@/components/BranchReReview";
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
import { PostReadyButton } from "@/components/PostingStatus";
import { readyToPostOffered, useOpenSubmitPanel, usePostingView } from "@/lib/use-posting-view";
import { PullRequestActivity } from "@/components/PullRequestActivity";
import { PullRequestIdentity } from "@/components/PullRequestIdentity";
import { MovedRowHeld, PullRequestMovedLine } from "@/components/PullRequestMovedLine";
import { SeverityGlyph, VerdictGlyph, verdictWord } from "@/components/StatusGlyph";
import { useGitHubStore } from "@/stores/github";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { NO_OPEN_FINDINGS } from "@/stores/review/slice-factory";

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
  const leftOut = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.leftOut ?? null,
  );
  const digest = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.digest ?? null);
  const pendingDrafts = useReviewStore((state) => {
    const slicePosting = selectActiveSlice(state)?.posting;
    return slicePosting === undefined ? 0 : pendingCount(slicePosting);
  });
  const pendingChecked = useReviewStore((state) => {
    const slicePosting = selectActiveSlice(state)?.posting;
    return slicePosting === undefined || unverifiedReason(slicePosting) === null;
  });
  const githubStatus = useGitHubStore((state) => state.status);
  const canAskActivity = pr !== null && readerFor(githubStatus).kind !== "nobody";
  const prFacts = usePullRequestFacts(pr, canAskActivity);
  const sessionId = useReviewStore((state) => state.activeSessionId);
  const readerRefresh = usePullRequestFactsStore((state) =>
    pr === null ? null : (state.readerRefreshes[factsKey(pr)] ?? null),
  );
  const postingView = usePostingView();
  const openSubmit = useOpenSubmitPanel();
  const submitFromBlock =
    postingView?.canPostHere === true ? () => openSubmit(postingView.sessionId) : null;
  const openPage = useReviewStore((state) => state.openPage);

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
  const leftOutHere = leftOutAt("summary", leftOut, true);
  const editedHere = editedSinceAt("summary", digest, true);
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
  counted: boolean;
  postDoor: ReactElement | null;
  openFindings: ReadonlySet<string>;
  focusedId: string | null;
  figures: FigureFiles;
};

function findingRowDomId(commentId: string): string {
  return `summary-finding-${commentId}`;
}

function Findings({
  model,
  counted,
  postDoor,
  openFindings,
  focusedId,
  figures,
}: FindingsProps): ReactElement {
  const [editing, setEditing] = useState<string | null>(null);
  const seenFocus = useRef(focusedId);
  useLayoutEffect(() => {
    const follow = rowToFollow(seenFocus.current, focusedId);
    seenFocus.current = focusedId;
    if (follow !== null) {
      document.getElementById(findingRowDomId(follow))?.scrollIntoView({ block: "nearest" });
    }
  }, [focusedId]);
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
        aria-current={focused ? "true" : undefined}
        onClick={() => {
          focusFinding(comment.id);
          toggleFinding(comment.id);
        }}
        onFocus={() => focusFinding(comment.id)}
        className={cn(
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
