import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  LoaderCircle,
  SquareTerminal,
  TriangleAlert,
} from "lucide-react";
import type { CommandTarget } from "../../../shared/agent-command-ipc";
import { branchReviews, branchStage, type BranchRow } from "../../../shared/local-branches";
import { localBranchKey } from "../../../shared/local-branches-ipc";
import type { QueuePressAction } from "../../../shared/review-queue";
import {
  ARCHIVABLE,
  ArchiveButton,
  ArchivedEntry,
  UNDER_ARCHIVE,
  UnarchiveButton,
} from "@/components/Archive";
import { CommandRunLine } from "@/components/CommandRunLine";
import { SettingsPlaceLink } from "@/components/GitHubSettingsLink";
import { ReadRing } from "@/components/ReadRing";
import { FocusChevron } from "@/components/ReviewFocus";
import { ColumnHeading } from "@/components/ReviewHistory";
import { Button } from "@/components/ui/button";
import { TooltipHint } from "@/components/ui/tooltip";
import { copiesPrompt, pressPlan } from "@/lib/agent-command-press";
import { queueCommandLine, stillRunningHint } from "@/lib/agent-command-words";
import { pressBranch } from "@/lib/branch-press";
import { branchButton, branchPressHint, branchStageLine } from "@/lib/branch-rows";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { localPrepareFailureWords } from "@/lib/local-prepare-failure-message";
import { absoluteTime, shortAge } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { runForTarget, runIsOut, useAgentCommandStore } from "@/stores/agent-command";
import { useArchiveUndoStore } from "@/stores/archive-undo";
import { useLocalBranchesStore, type BranchOutcome } from "@/stores/local-branches";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { selectActiveSlice, useReviewStore } from "@/stores/review";
import { useReviewQueueStore } from "@/stores/review-queue";

// The start tab's "Your branches": the reader's own branches from their projects folders, under
// the reviews in the right column, each with one button by its stage (`lib/branch-rows.ts`). The
// column is narrow, so a row is two lines: the branch, and its repository, age and stage. With no
// projects folder yet, one quiet line that opens main's dialog to choose one.

/** How many branches show before "N more". */
const BRANCHES_SHOWN = 5;

type BranchesSectionProps = {
  /** The rows not archived, or a search's matches among them. */
  rows: readonly BranchRow[];
  /** The branches the reader archived, listed under the Archived entry at the section's foot. */
  archived: readonly BranchRow[];
  searching: boolean;
  now: Date;
  /** Whether to say what Review runs here: the pull requests' column says it while gh is
   * connected. */
  commandHint: boolean;
};

export function BranchesSection({
  rows,
  archived,
  searching,
  now,
  commandHint,
}: BranchesSectionProps): ReactElement | null {
  const folders = useLocalBranchesStore((state) => state.folders);
  const scan = useLocalBranchesStore((state) => state.scan);
  const choose = useLocalBranchesStore((state) => state.chooseFolders);
  const outcomes = useLocalBranchesStore((state) => state.outcomes);
  const press = useBranchPress();
  const setArchived = useLocalBranchesStore((state) => state.setArchived);
  const offerUndo = useArchiveUndoStore((state) => state.offerUndo);
  const archive = (row: BranchRow): void => {
    void setArchived(row.branch, true);
    offerUndo(row.branch.name, () => void setArchived(row.branch, false));
  };
  const commandLine = queueCommandLine(useAgentCommandStore((state) => state.status));
  const [unfolded, setUnfolded] = useState(false);

  if (folders === null) {
    return null;
  }
  const line = "py-1.5 text-sm leading-snug text-text-muted";
  const shown = searching || unfolded ? rows : rows.slice(0, BRANCHES_SHOWN);
  return (
    <section aria-labelledby="branches-heading" className="mt-4 border-t border-border pt-3">
      <ColumnHeading id="branches-heading">Your branches</ColumnHeading>
      {folders.length === 0 ? (
        <p className={line}>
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
        <>
          {commandHint && commandLine !== null && rows.length > 0 && (
            <p
              className={cn(
                "pb-1 text-xs",
                commandLine.warning ? "text-text-muted" : "text-text-faint",
              )}
            >
              {commandLine.warning && (
                <TriangleAlert
                  aria-hidden="true"
                  className="mr-1 inline size-3.5 -translate-y-px align-middle text-warning"
                />
              )}
              {commandLine.sentence} <SettingsPlaceLink section="github" place="Change" />
            </p>
          )}
          {scan.phase === "loaded" && rows.length === 0 && (
            <p className={line}>
              {searching
                ? "No branch matches."
                : archived.length > 0
                  ? "Every branch is archived."
                  : "No recent branches of yours in your projects folders."}
            </p>
          )}
          {scan.phase === "failed" && (
            <p className={line}>Reviewer could not list your branches.</p>
          )}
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
      )}
    </section>
  );
}

type BranchPress = (row: BranchRow, action: QueuePressAction, focus: string) => Promise<void>;

/** A row's press, its outcome kept in the store by the branch's key, and the scan asked again
 * after it. */
function useBranchPress(): BranchPress {
  const setOutcome = useLocalBranchesStore((state) => state.setOutcome);
  const refresh = useLocalBranchesStore((state) => state.refresh);
  // A prompt that lands after the reader left the start tab must not overwrite what they copied
  // since.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return async (row, action, focus) => {
    const key = localBranchKey(row.branch.repo, row.branch.name);
    setOutcome(key, { kind: "preparing" });
    const result = await pressBranch({ branch: row.branch, repo: row.repo, action, focus });
    void refresh();
    if (result.kind === "failed") {
      setOutcome(key, { kind: "failed", failure: result.failure });
      return;
    }
    const outcome = { ...result, kind: "prompt", onClipboard: false } as const;
    setOutcome(key, outcome);
    if (copiesPrompt(result.command) && mounted.current) {
      navigator.clipboard.writeText(result.prompt).then(
        () => setOutcome(key, { ...outcome, onClipboard: true }),
        () => {},
      );
    }
  };
}

function targetOf(row: BranchRow): CommandTarget {
  return { kind: "branch", repo: row.branch.repo, branch: row.branch.name };
}

function BranchRowView({
  row,
  now,
  outcome,
  onPress,
  onArchive,
}: {
  row: BranchRow;
  now: Date;
  outcome: BranchOutcome | null;
  onPress: (action: QueuePressAction, focus: string) => void;
  onArchive: () => void;
}): ReactElement {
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
      {/* Its own row, so the button's width on the line below does not cut the name. */}
      <span className="col-span-2 flex min-w-0 items-center justify-between gap-x-2">
        <TooltipHint
          content={`${branch.name}: ${branch.ahead} ${branch.ahead === 1 ? "commit" : "commits"} ahead of ${base}`}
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
      <span className="flex min-w-0 items-center gap-x-1.5 overflow-hidden text-xs whitespace-nowrap text-muted-foreground">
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
      </span>
      <span className="justify-self-end">
        <BranchButtonView row={row} outcome={outcome} onPress={onPress} />
      </span>
      <div className="col-span-2">
        <BranchOutcomeView outcome={outcome} target={targetOf(row)} />
      </div>
      {/* Last, so Tab meets it after the row's own button; drawn over the age, as a pull request's. */}
      <ArchiveButton onArchive={onArchive} className="absolute top-1 right-1.5" />
    </div>
  );
}

/** An archived branch under the section's Archived entry: its name and where it is, and the way
 * back. */
function ArchivedBranchRow({
  row,
  now,
  onUnarchive,
}: {
  row: BranchRow;
  now: Date;
  onUnarchive: () => void;
}): ReactElement {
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

function BranchButtonView({
  row,
  outcome,
  onPress,
}: {
  row: BranchRow;
  outcome: BranchOutcome | null;
  onPress: (action: QueuePressAction, focus: string) => void;
}): ReactElement {
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);
  const plan = pressPlan(useAgentCommandStore((state) => state.status));
  const running = useAgentCommandStore((state) =>
    runIsOut(runForTarget(state.runs, targetOf(row))),
  );
  const button = branchButton(row.stage);
  if (button.kind === "open") {
    return (
      <Button
        size="xs"
        variant={button.primary ? "default" : "outline"}
        onClick={() => void openReviewByPath(button.path)}
      >
        {button.label}
      </Button>
    );
  }
  const preparing = outcome?.kind === "preparing";
  const holds = running && plan.kind === "run" ? stillRunningHint(plan.name) : null;
  const press = (
    <TooltipHint content={holds ?? branchPressHint(button.action, plan)} side="top" align="end">
      <Button
        size="xs"
        variant={button.quiet ? "ghost" : "outline"}
        // `aria-disabled` while it waits, so the tooltip that says why still opens.
        className={cn(
          holds !== null && "cursor-default opacity-50",
          !button.quiet && "rounded-r-none",
        )}
        disabled={preparing}
        aria-disabled={holds !== null}
        onClick={() => {
          if (holds === null) {
            onPress(button.action, "");
          }
        }}
      >
        {preparing || running ? (
          <LoaderCircle className="animate-spin" />
        ) : (
          plan.kind === "run" && <SquareTerminal aria-hidden="true" />
        )}
        {preparing ? "Preparing…" : running ? "Running…" : button.label}
      </Button>
    </TooltipHint>
  );
  if (button.quiet) {
    return press;
  }
  return (
    <span className="inline-flex">
      {press}
      <FocusChevron
        size="xs"
        label={button.label}
        disabled={preparing || holds !== null}
        onPress={(focus) => onPress(button.action, focus)}
      />
    </span>
  );
}

/** Under a row: why main could not make the branch ready, the prompt copied, or the line about the
 * reader's command, which `CommandRunLine` also finds for a run started from elsewhere. */
function BranchOutcomeView({
  outcome,
  target,
}: {
  outcome: BranchOutcome | null;
  target: CommandTarget;
}): ReactElement | null {
  if (outcome?.kind === "preparing") {
    return null;
  }
  if (outcome?.kind === "failed") {
    const words = localPrepareFailureWords(outcome.failure);
    return (
      <p role="status" className="mt-0.5 text-xs leading-relaxed text-text-muted">
        <TooltipHint content={words.path} side="bottom" align="start">
          <span>{words.problem}</span>
        </TooltipHint>
        {words.remedy !== null && ` ${words.remedy}`}
      </p>
    );
  }
  if (outcome?.kind === "prompt" && outcome.command.kind === "none") {
    return (
      <PromptCopiedLine
        prompt={outcome.prompt}
        onClipboard={outcome.onClipboard}
        notice={outcome.historyNotice}
      />
    );
  }
  return (
    <>
      <CommandRunLine
        target={target}
        press={outcome?.command ?? null}
        onClipboard={outcome?.onClipboard ?? false}
        prompt={outcome?.prompt ?? null}
        className="mt-0.5"
      />
      {outcome !== null && outcome.historyNotice !== null && (
        <p className="text-xs text-text-muted">{outcome.historyNotice}</p>
      )}
    </>
  );
}

function PromptCopiedLine({
  prompt,
  onClipboard,
  notice,
}: {
  prompt: string;
  onClipboard: boolean;
  notice: string | null;
}): ReactElement {
  const { copied, confirm } = useCopyFeedback();
  return (
    <p role="status" className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
      <span>{onClipboard ? "Prompt copied. Paste it to your agent." : "The prompt is ready."}</span>
      <button
        type="button"
        onClick={() => void navigator.clipboard.writeText(prompt).then(confirm, () => {})}
        className="inline-flex items-center gap-1 rounded-sm text-text-muted underline decoration-text-faint underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {copied ? (
          <Check aria-hidden="true" className="size-3" />
        ) : (
          <Copy aria-hidden="true" className="size-3" />
        )}
        {onClipboard ? "Copy again" : "Copy"}
      </button>
      {notice !== null && <span className="basis-full">{notice}</span>}
    </p>
  );
}

/** Under the Summary's drift line, for a review of one of the reader's branches that has moved
 * since: the branch row's own button (Re-review, or Read once a review of the new tip is here),
 * and what its press came to. Nothing when the branch is not one the projects scan lists. */
export function BranchReReview(): ReactElement | null {
  const now = useCoarseNow();
  const repoPath = useReviewStore((state) => selectActiveSlice(state)?.repo.path ?? null);
  const name = useReviewStore((state) => selectActiveSlice(state)?.reviewOrigin?.head ?? null);
  const scan = useLocalBranchesStore((state) => state.scan);
  const outcomes = useLocalBranchesStore((state) => state.outcomes);
  const recents = useRecentReviewsStore((state) => state.reviews);
  const presses = useReviewQueueStore((state) => state.presses);
  const runs = useAgentCommandStore((state) => state.runs);
  const press = useBranchPress();
  useEffect(() => {
    void useLocalBranchesStore.getState().load();
  }, []);
  if (scan.phase !== "loaded" || repoPath === null || name === null) {
    return null;
  }
  const branch = scan.value.branches.find(
    (candidate) =>
      candidate.name === name &&
      (candidate.appWorktree === repoPath ||
        scan.value.repos.some(
          (repo) => repo.path === candidate.repo && repo.worktrees.includes(repoPath),
        )),
  );
  const repo = scan.value.repos.find((candidate) => candidate.path === branch?.repo);
  if (branch === undefined || repo === undefined) {
    return null;
  }
  const key = localBranchKey(branch.repo, branch.name);
  const reviews = branchReviews(branch, repo, recents);
  const target = { kind: "branch", repo: branch.repo, branch: branch.name } as const;
  const run = runForTarget(runs, target);
  const stage = branchStage(
    branch,
    reviews,
    presses[key] ?? null,
    run === null ? null : { startedAt: Date.parse(run.startedAt), ended: !runIsOut(run) },
    now.getTime(),
  );
  if (stage.kind === "unreviewed" || stage.kind === "reviewed") {
    return null;
  }
  const row: BranchRow = { branch, repo, reviews, stage };
  const outcome = outcomes[key] ?? null;
  return (
    <div className="mt-2">
      <BranchButtonView
        row={row}
        outcome={outcome}
        onPress={(action, focus) => void press(row, action, focus)}
      />
      <BranchOutcomeView outcome={outcome} target={target} />
    </div>
  );
}
