import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { ArrowRight, ChevronDown, ChevronRight, CircleSlash, History } from "lucide-react";
import { countLabel } from "../../../shared/plural";
import type { PlainRun } from "../../../shared/markdown";
import {
  bodyAfterClaim,
  countPhrase,
  groupTitle,
  rowToFollow,
  type SummaryModel,
  type SummaryRow,
} from "@/lib/summary";
import type { FigureFiles } from "@/lib/document-figures";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { CommentBody } from "@/components/CommentBody";
import { CommentEvidence } from "@/components/CommentEvidence";
import { CommentPostable } from "@/components/CommentPostable";
import { FindingSlice } from "@/components/document/FindingSlice";
import { OpenCommentOnGitHubButton } from "@/components/OpenOnGitHub";
import { SeverityGlyph } from "@/components/StatusGlyph";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { NO_OPEN_FINDINGS } from "@/stores/review/slice-factory";
import { TriageFoot } from "@/components/SummaryTriage";

export function FindingCounts({ model }: { model: SummaryModel }): ReactElement {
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
  figures: FigureFiles;
};

function findingRowDomId(commentId: string): string {
  return `summary-finding-${commentId}`;
}

export function Findings({ model, counted, postDoor, figures }: FindingsProps): ReactElement {
  const openFindings = useReviewStore(
    (state) => selectActiveSlice(state)?.openFindings ?? NO_OPEN_FINDINGS,
  );
  const focusedId = useReviewStore((state) => selectActiveSlice(state)?.activeCommentId ?? null);
  const [editing, setEditing] = useState<string | null>(null);
  const seenFocus = useRef(focusedId);
  // Follow focus only when it moves while mounted; the page frame owns the scroll position on mount.
  useLayoutEffect(() => {
    const follow = rowToFollow(seenFocus.current, focusedId);
    seenFocus.current = focusedId;
    if (follow !== null) {
      document.getElementById(findingRowDomId(follow))?.scrollIntoView({ block: "nearest" });
    }
  }, [focusedId]);
  // Move keyboard focus with the focused row, but only if focus is already on a row.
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
  const { comment } = row;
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
        <FindingDetail
          row={row}
          figures={figures}
          editingPostable={editingPostable}
          onEditPostable={onEditPostable}
          onOpenInDiff={openInDiff}
        />
      )}
    </li>
  );
});

type FindingDetailProps = {
  row: SummaryRow;
  figures: FigureFiles;
  editingPostable: boolean;
  onEditPostable: (editingNow: boolean) => void;
  onOpenInDiff: () => void;
};

function FindingDetail({
  row,
  figures,
  editingPostable,
  onEditPostable,
  onOpenInDiff,
}: FindingDetailProps): ReactElement {
  const editComment = useReviewStore((state) => state.editComment);
  const { comment } = row;
  const rest = useMemo(() => bodyAfterClaim(comment.body), [comment.body]);
  return (
    <div className="space-y-3 pt-2 pb-5">
      {row.outdated && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <History aria-hidden="true" className="size-3 shrink-0 text-warning" />
          Outdated
        </p>
      )}
      {rest !== null && <CommentBody body={rest} />}
      {!row.outdated && <FindingSlice files={figures} anchor={comment} onOpen={onOpenInDiff} />}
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
          <Button variant="ghost" size="sm" className="ml-auto text-primary" onClick={onOpenInDiff}>
            Open in diff
            <ArrowRight aria-hidden="true" data-icon="inline-end" />
          </Button>
        )}
      </TriageFoot>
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
