import { useState, type ReactElement } from "react";
import { ChevronDown, LoaderCircle, TriangleAlert } from "lucide-react";
import type { BranchRow } from "../../../shared/local-branches";
import { localBranchKey } from "../../../shared/local-branches-ipc";
import { countLabel } from "../../../shared/plural";
import type { QueuePressAction } from "../../../shared/review-queue";
import {
  ARCHIVABLE,
  ArchiveButton,
  ArchivedEntry,
  UNDER_ARCHIVE,
  UnarchiveButton,
} from "@/components/Archive";
import {
  BranchButtonView,
  BranchOutcomeView,
  targetOf,
  useBranchPress,
} from "@/components/BranchButton";
import { SettingsPlaceLink } from "@/components/GitHubSettingsLink";
import { PastReviews } from "@/components/PastReviews";
import { ReadRing } from "@/components/ReadRing";
import { ColumnHeading } from "@/components/ReviewHistory";
import { TooltipHint } from "@/components/ui/tooltip";
import { queueCommandLine } from "@/lib/agent-command-words";
import { branchStageLine } from "@/lib/branch-rows";
import { absoluteTime, shortAge } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { useAgentCommandStore } from "@/stores/agent-command";
import { useArchiveUndoStore } from "@/stores/archive-undo";
import { useLocalBranchesStore, type BranchOutcome } from "@/stores/local-branches";

const BRANCHES_SHOWN = 5;

type BranchesSectionProps = {
  rows: readonly BranchRow[];
  archived: readonly BranchRow[];
  searching: boolean;
  now: Date;
  commandHint: boolean;
};

const LINE = "py-1.5 text-sm leading-snug text-text-muted";

function emptyWords(searching: boolean, archivedCount: number): string {
  if (searching) {
    return "No branch matches.";
  }
  return archivedCount > 0
    ? "Every branch is archived."
    : "No recent branches of yours in your projects folders.";
}

export function BranchesSection(props: BranchesSectionProps): ReactElement | null {
  const folders = useLocalBranchesStore((state) => state.folders);
  const choose = useLocalBranchesStore((state) => state.chooseFolders);

  if (folders === null) {
    return null;
  }
  return (
    <section aria-labelledby="branches-heading" className="mt-4 border-t border-border pt-3">
      <ColumnHeading id="branches-heading">Your branches</ColumnHeading>
      {folders.length === 0 ? (
        <p className={LINE}>
          See your branches here.{" "}
          <button
            type="button"
            onClick={() => void choose()}
            className="rounded-sm text-foreground underline decoration-text-faint underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            Choose your projects folder…
          </button>
        </p>
      ) : (
        <BranchList {...props} />
      )}
    </section>
  );
}

function CommandHint(): ReactElement | null {
  const commandLine = queueCommandLine(useAgentCommandStore((state) => state.status));
  if (commandLine === null) {
    return null;
  }
  return (
    <p className={cn("pb-1 text-xs", commandLine.warning ? "text-text-muted" : "text-text-faint")}>
      {commandLine.warning && (
        <TriangleAlert
          aria-hidden="true"
          className="mr-1 inline size-3.5 -translate-y-px align-middle text-warning"
        />
      )}
      {commandLine.sentence} <SettingsPlaceLink section="github" place="Change" />
    </p>
  );
}

function BranchList({
  rows,
  archived,
  searching,
  now,
  commandHint,
}: BranchesSectionProps): ReactElement {
  const scan = useLocalBranchesStore((state) => state.scan);
  const outcomes = useLocalBranchesStore((state) => state.outcomes);
  const press = useBranchPress();
  const setArchived = useLocalBranchesStore((state) => state.setArchived);
  const offerUndo = useArchiveUndoStore((state) => state.offerUndo);
  const archive = (row: BranchRow): void => {
    void setArchived(row.branch, true);
    offerUndo(row.branch.name, () => void setArchived(row.branch, false));
  };
  const [unfolded, setUnfolded] = useState(false);
  const shown = searching || unfolded ? rows : rows.slice(0, BRANCHES_SHOWN);
  return (
    <>
      {commandHint && rows.length > 0 && <CommandHint />}
      {scan.phase === "loaded" && rows.length === 0 && (
        <p className={LINE}>{emptyWords(searching, archived.length)}</p>
      )}
      {scan.phase === "failed" && <p className={LINE}>Reviewer could not list your branches.</p>}
      {(scan.phase === "loading" || scan.phase === "idle") && <div className="min-h-12" />}
      <div className="flex flex-col">
        {shown.map((row) => {
          const key = localBranchKey(row.branch.repo, row.branch.name);
          return (
            <BranchRowView
              key={key}
              row={row}
              now={now}
              outcome={outcomes[key] ?? null}
              onPress={(action, focus) => void press(row, action, focus)}
              onArchive={() => archive(row)}
            />
          );
        })}
      </div>
      {rows.length > shown.length && (
        <button
          type="button"
          onClick={() => setUnfolded(true)}
          className="mt-1 inline-flex items-center gap-1 rounded-sm text-xs text-text-faint outline-none hover:text-text-muted focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDown aria-hidden="true" className="size-3.5" />
          {rows.length - shown.length} more
        </button>
      )}
      <ArchivedEntry count={archived.length} className="mt-1.5">
        {archived.map((row) => (
          <ArchivedBranchRow
            key={localBranchKey(row.branch.repo, row.branch.name)}
            row={row}
            now={now}
            onUnarchive={() => void setArchived(row.branch, false)}
          />
        ))}
      </ArchivedEntry>
    </>
  );
}

type BranchRowViewProps = {
  row: BranchRow;
  now: Date;
  outcome: BranchOutcome | null;
  onPress: (action: QueuePressAction, focus: string) => void;
  onArchive: () => void;
};

function BranchRowView({
  row,
  now,
  outcome,
  onPress,
  onArchive,
}: BranchRowViewProps): ReactElement {
  const { branch, repo, stage } = row;
  const line = branchStageLine(stage, now.getTime());
  const base = repo.base ?? "the default branch";
  return (
    <div
      className={cn(
        "relative -mx-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 rounded-md px-2 py-1.5 hover:bg-muted/80",
        ARCHIVABLE,
      )}
    >
      <span className="col-span-2 flex min-w-0 items-center justify-between gap-x-2">
        <TooltipHint
          content={`${branch.name}: ${countLabel(branch.ahead, "commit")} ahead of ${base}`}
          side="top"
          align="start"
        >
          <span
            className={cn(
              "min-w-0 truncate text-sm leading-5 text-foreground",
              stage.kind === "ready" && "font-semibold",
            )}
          >
            {branch.name}
          </span>
        </TooltipHint>
        <span
          className={cn("shrink-0 text-xs text-text-faint tabular-nums", UNDER_ARCHIVE)}
          title={absoluteTime(branch.committedAt)}
        >
          {shortAge(branch.committedAt, now)}
        </span>
      </span>
      <span className="@container flex min-w-0 items-center gap-x-1.5 overflow-hidden text-xs whitespace-nowrap text-muted-foreground">
        <span className="min-w-0 shrink-[3] truncate">{repo.name}</span>
        <span aria-hidden="true" className="text-text-faint">
          ·
        </span>
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {line.mark === "spinner" && (
            <LoaderCircle aria-hidden="true" className="size-3 shrink-0 animate-spin" />
          )}
          {line.mark === "ring" && stage.kind === "reading" && (
            <ReadRing tally={{ read: stage.read, total: stage.total }} />
          )}
          <span className="truncate">{line.text}</span>
        </span>
        {line.detail !== null && (
          <span className="hidden min-w-0 shrink-[2] truncate text-text-faint lg:inline">
            {line.detail}
          </span>
        )}
        {row.reviews.length > 0 && (
          <span aria-hidden="true" className="text-text-faint">
            ·
          </span>
        )}
        <PastReviews heading={`Reviews of ${branch.name}`} reviews={row.reviews} now={now} />
      </span>
      <span className="justify-self-end">
        <BranchButtonView row={row} outcome={outcome} onPress={onPress} />
      </span>
      <div className="col-span-2">
        <BranchOutcomeView outcome={outcome} target={targetOf(row)} />
      </div>
      <ArchiveButton onArchive={onArchive} className="absolute top-1 right-1.5" />
    </div>
  );
}

type ArchivedBranchRowProps = {
  row: BranchRow;
  now: Date;
  onUnarchive: () => void;
};

function ArchivedBranchRow({ row, now, onUnarchive }: ArchivedBranchRowProps): ReactElement {
  const { branch, repo } = row;
  return (
    <div className="-mx-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-md px-2 py-1.5">
      <span className="flex min-w-0 flex-col">
        <span className="min-w-0 truncate text-sm leading-5 text-text-muted">{branch.name}</span>
        <span className="flex min-w-0 gap-x-1.5 text-xs whitespace-nowrap text-text-faint">
          <span className="min-w-0 truncate">{repo.name}</span>
          <span aria-hidden="true">·</span>
          <span className="shrink-0 tabular-nums" title={absoluteTime(branch.committedAt)}>
            {shortAge(branch.committedAt, now)}
          </span>
        </span>
      </span>
      <UnarchiveButton onUnarchive={onUnarchive} />
    </div>
  );
}
