import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import {
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  FolderGit2,
  GitPullRequest,
  LoaderCircle,
} from "lucide-react";
import { pullRequestTarget } from "../../../shared/agent-command-ipc";
import type { GitHubFailure, GitHubPullRequestInfo } from "../../../shared/github-ipc";
import { connectedLogin } from "../../../shared/github-posting";
import { pullRequestLabel, type PullRequest } from "../../../shared/pull-request";
import type {
  BaseSuggestion,
  PullRequestFailure,
  PullRequestWorktree,
  WorktreeChange,
} from "../../../shared/pull-request-ipc";
import { SpacedParts } from "@/components/SpacedParts";
import { CommandRunLine } from "@/components/CommandRunLine";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { OpenNamedPullRequestButton } from "@/components/OpenOnGitHub";
import { SettingsPlaceLink } from "@/components/GitHubSettingsLink";
import { TooltipHint } from "@/components/ui/tooltip";
import { copiesPrompt, pressCommand, pressPlan, runRequest } from "@/lib/agent-command-press";
import { dialogRunLine } from "@/lib/agent-command-words";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { githubUncheckedReason } from "@/lib/github-failure-message";
import { openPullRequestOnGitHub } from "@/lib/open-on-github";
import {
  pullRequestFailureMessage,
  pullRequestInputMessage,
} from "@/lib/pull-request-failure-message";
import { readPullRequestInput } from "@/lib/pull-request-input";
import { openPullRequestHint, pullRequestFacts, pullRequestName } from "@/lib/pull-request-names";
import { reviewedHere } from "@/lib/recent-reviews";
import { queueActionFor, queuePrompt } from "@/lib/review-queue";
import { shortSha } from "@/lib/refs";
import { shortPath } from "@/lib/short-path";
import { absoluteTime } from "@/lib/relative-time";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { cn } from "@/lib/utils";
import { useAgentCommandStore, type PressCommand } from "@/stores/agent-command";
import { useGitHubStore } from "@/stores/github";
import {
  refetchRunsFor,
  suggestedBase,
  usePullRequestStore,
  validBase,
  type DialogPrompt,
} from "@/stores/pull-request";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewStore } from "@/stores/review";
import { queueFor, useReviewQueueStore } from "@/stores/review-queue";
import { useSettingsStore } from "@/stores/settings";

export function PullRequestDialog(): ReactElement {
  const open = usePullRequestStore((state) => state.open);
  const openDialog = usePullRequestStore((state) => state.openDialog);
  const close = usePullRequestStore((state) => state.close);

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? openDialog() : close())}>
      <DialogContent className="top-[10vh] flex max-h-[80vh] w-[min(40rem,calc(100%-4rem))] max-w-none translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-none">
        <header className="flex shrink-0 flex-col gap-1 border-b border-border px-5 py-4 pr-12">
          <DialogPrimitive.Title className="text-base leading-none font-medium text-foreground">
            Review Pull Request
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="text-sm text-text-muted">
            Fetches it into a worktree beside your checkout, then copies a prompt for your agent, or
            hands it to your command if you set one in Settings. Your branch and your uncommitted
            work are not touched.
          </DialogPrimitive.Description>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-5 py-4">
          <AddressSection />
          <CheckoutSection />
          <PrepareSection />
          <WorktreesSection />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SectionTitle({ children }: { children: ReactNode }): ReactElement {
  return <h3 className="text-xs text-text-muted">{children}</h3>;
}

function Problem({ children }: { children: ReactNode }): ReactElement {
  return (
    <p role="alert" className="text-sm leading-snug text-destructive">
      {children}
    </p>
  );
}

const PATH_MAX = 44;

const PROMPT_SETTINGS_PLACE = "Settings ▸ GitHub";

function Spinner(): ReactElement {
  return <LoaderCircle aria-hidden="true" className="animate-spin" />;
}

function AddressSection(): ReactElement {
  const input = usePullRequestStore((state) => state.input);
  const setInput = usePullRequestStore((state) => state.setInput);
  const locate = usePullRequestStore((state) => state.locate);
  const busy = usePullRequestStore((state) => state.busy);
  const refetch = usePullRequestStore((state) => state.refetch);
  const read = readPullRequestInput(input);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (read.kind === "pullRequest") {
      void locate(read.pullRequest);
    }
  };

  return (
    <form className="flex flex-col gap-1.5" onSubmit={submit}>
      <label htmlFor="pull-request-address" className="text-sm text-foreground">
        Pull request
      </label>
      <div className="flex gap-2">
        <Input
          id="pull-request-address"
          autoFocus
          value={input}
          placeholder="https://github.com/owner/repo/pull/123 or owner/repo#123"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-invalid={read.kind === "problem"}
          onChange={(event) => setInput(event.target.value)}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={
            read.kind !== "pullRequest" ||
            busy !== null ||
            refetchRunsFor(refetch, read.pullRequest)
          }
        >
          {busy === "locating" && <Spinner />}
          Find
        </Button>
      </div>
      {read.kind === "problem" && <Problem>{pullRequestInputMessage(read.problem)}</Problem>}
    </form>
  );
}

function CheckoutSection(): ReactElement | null {
  const target = usePullRequestStore((state) => state.target);
  const checkout = usePullRequestStore((state) => state.checkout);
  const busy = usePullRequestStore((state) => state.busy);
  const failure = usePullRequestStore((state) => state.failure);
  const prepared = usePullRequestStore((state) => state.prepared);
  const pickCheckout = usePullRequestStore((state) => state.pickCheckout);
  const cloneCheckout = usePullRequestStore((state) => state.cloneCheckout);
  const info = usePullRequestStore((state) => state.info);
  const overviewFetching = usePullRequestStore((state) =>
    refetchRunsFor(state.refetch, state.target),
  );

  if (target === null) {
    return null;
  }
  const ownFailure = checkout.kind !== "found" && failure !== null && prepared === null;

  return (
    <section className="flex flex-col gap-2">
      <PullRequestHeading pr={target} info={info.phase === "loaded" ? info.info : null} />
      {checkout.kind === "none" && busy === "locating" && (
        <p className="text-sm text-text-muted">Looking among the repositories Reviewer knows…</p>
      )}
      {checkout.kind === "found" && (
        <div className="flex items-center gap-2">
          <FolderGit2 aria-hidden="true" className="size-4 shrink-0 text-text-muted" />
          <TooltipHint content={checkout.checkout.repo.path} side="top" align="start">
            <p
              id="pull-request-checkout"
              className="min-w-0 flex-1 truncate text-sm text-foreground"
            >
              {shortPath(checkout.checkout.repo.path, PATH_MAX)}{" "}
              <span className="ml-2 text-text-muted">remote {checkout.checkout.remote}</span>
            </p>
          </TooltipHint>
          <Button
            variant="ghost"
            size="xs"
            className="shrink-0 text-text-muted"
            disabled={busy !== null}
            onClick={() => void pickCheckout()}
          >
            Use another…
          </Button>
        </div>
      )}
      {checkout.kind === "notFound" && (
        <>
          <p className="text-sm text-text-muted">
            None of the repositories Reviewer knows has a remote for {target.owner}/{target.repo}.
            Point it at your checkout. Reviewer remembers it for this repository&apos;s next pull
            request.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={busy !== null} onClick={() => void pickCheckout()}>
              {busy === "picking" && <Spinner />}
              Locate Repository…
            </Button>
            <Button
              variant="ghost"
              disabled={busy !== null || overviewFetching}
              onClick={() => void cloneCheckout()}
            >
              {busy === "cloning" && <Spinner />}
              {busy === "cloning" ? "Cloning…" : "No checkout? Clone one…"}
            </Button>
            {busy === "cloning" && <CancelButton />}
          </div>
          <p className="text-xs text-text-faint">
            A clone is partial: the history and the default branch&apos;s files now, any other
            version of a file only when something needs it.
          </p>
        </>
      )}
      {ownFailure && <FailureLine failure={failure} />}
    </section>
  );
}

function PrepareSection(): ReactElement | null {
  const target = usePullRequestStore((state) => state.target);
  const checkout = usePullRequestStore((state) => state.checkout);
  const base = usePullRequestStore((state) => state.base);
  const setBase = usePullRequestStore((state) => state.setBase);
  const busy = usePullRequestStore((state) => state.busy);
  const failure = usePullRequestStore((state) => state.failure);
  const prepared = usePullRequestStore((state) => state.prepared);
  const prepare = usePullRequestStore((state) => state.prepare);
  const info = usePullRequestStore((state) => state.info);
  const overviewFetching = usePullRequestStore((state) =>
    refetchRunsFor(state.refetch, state.target),
  );
  const githubStatus = useGitHubStore((state) => state.status);
  const template = useSettingsStore((state) => state.resolved.pullRequestPrompt);
  const queueEntry = useReviewQueueStore((state) => state.entry);
  const refreshPullRequestHeads = useReviewStore((state) => state.refreshPullRequestHeads);
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);
  const close = usePullRequestStore((state) => state.close);
  const recents = useRecentReviewsStore((state) => state.reviews);
  const refreshRecents = useRecentReviewsStore((state) => state.refresh);
  useEffect(() => {
    void refreshRecents();
  }, [refreshRecents]);
  const plan = pressPlan(useAgentCommandStore((state) => state.status));
  const runCommand = useAgentCommandStore((state) => state.run);
  const { copied, confirm } = useCopyFeedback();
  const [onClipboard, setOnClipboard] = useState(false);
  const [command, setCommand] = useState<PressCommand | null>(null);
  const [promptShown, setPromptShown] = useState(false);
  const resultBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (prepared !== null) {
      resultBox.current?.scrollIntoView({ block: "nearest" });
    }
  }, [prepared, onClipboard]);

  if (target === null || checkout.kind !== "found") {
    return null;
  }
  const validated = validBase(base);
  const reviewed = reviewedHere(recents, target);

  const copy = (text: string): void => {
    navigator.clipboard.writeText(text).then(
      () => {
        setOnClipboard(true);
        confirm();
      },
      () => setOnClipboard(false),
    );
  };

  const run = (event: FormEvent): void => {
    event.preventDefault();
    if (validated === null) {
      return;
    }
    setOnClipboard(false);
    setCommand(null);
    const login = connectedLogin(githubStatus);
    const queue = login === null ? null : queueFor(queueEntry, login);
    const action = queueActionFor(queue?.phase === "loaded" ? queue.value : null, recents, target);
    const prompt: DialogPrompt = (pr, made, history) => queuePrompt(pr, made, history, template);
    void prepare(prompt).then(async (result) => {
      if (result === null) {
        return;
      }
      void refreshPullRequestHeads(target);
      const title = info.phase === "loaded" ? info.info.title : "";
      const author = info.phase === "loaded" ? info.info.author : null;
      const pressed = await pressCommand(
        pressPlan(useAgentCommandStore.getState().status),
        runRequest({
          pr: target,
          action,
          base: validated,
          head: result.result.head,
          title,
          author,
          prompt: result.prompt,
          focus: "",
        }),
        runCommand,
      );
      setCommand(pressed);
      if (copiesPrompt(pressed) && usePullRequestStore.getState().open) {
        copy(result.prompt);
      }
    });
  };

  return (
    <section className="flex flex-col gap-3">
      <form className="flex flex-col gap-1.5" onSubmit={run}>
        <TooltipHint
          content={baseNote(
            suggestedBase(checkout.suggested, info)?.from ?? null,
            checkout.checkout.remote,
            validated,
            info.phase === "failed" ? { failure: info.failure } : null,
          )}
          side="top"
          align="start"
          className="max-w-sm"
        >
          <label
            htmlFor="pull-request-base"
            className="cursor-help self-start text-sm text-foreground underline decoration-text-faint decoration-dotted underline-offset-4"
          >
            Base branch
          </label>
        </TooltipHint>
        <div className="flex gap-2">
          <Input
            id="pull-request-base"
            value={base}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-invalid={validated === null}
            className="font-mono md:text-code"
            onChange={(event) => setBase(event.target.value)}
          />
          <Button type="submit" disabled={validated === null || busy !== null || overviewFetching}>
            {busy === "preparing" && <Spinner />}
            {busy === "preparing" ? "Fetching…" : "Fetch and make worktree"}
          </Button>
          {busy === "preparing" && <CancelButton />}
          {reviewed !== null && busy !== "preparing" && (
            <TooltipHint
              content={`Open your review of it from ${absoluteTime(reviewed.modified)}`}
              side="top"
            >
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  close();
                  void openReviewByPath(reviewed.path);
                }}
              >
                Open existing review
              </Button>
            </TooltipHint>
          )}
        </div>
        {busy === "preparing" && <CancelNote />}
        {plan.kind === "run" && busy !== "preparing" && (
          <p className="text-xs text-text-muted">{dialogRunLine(plan)}</p>
        )}
        {overviewFetching && (
          <p className="text-xs text-text-muted">
            The overview is fetching this pull request&apos;s new commits. Fetch here once it is
            done.
          </p>
        )}
      </form>
      {failure !== null && <FailureLine failure={failure} />}
      {prepared !== null && (
        <div
          ref={resultBox}
          id="pull-request-result"
          className="flex flex-col gap-2 rounded-xl bg-muted p-3"
        >
          <TooltipHint content={prepared.result.worktree} side="top" align="start">
            <p className="flex min-w-0 items-start gap-2 text-sm text-foreground">
              <GitPullRequest
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-text-muted"
              />
              <span className="min-w-0">
                {worktreeSentence(prepared.result.change)}{" "}
                <span className="whitespace-nowrap text-text-muted">
                  {shortPath(prepared.result.worktree, PATH_MAX)}
                </span>
                , at <span className="font-mono text-code">{shortSha(prepared.result.head)}</span>.
              </span>
            </p>
          </TooltipHint>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <Button variant="outline" size="sm" onClick={() => copy(prepared.prompt)}>
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copied ? "Copied" : "Copy prompt"}
            </Button>
            {onClipboard && (
              <span className="text-xs text-text-muted">
                Paste it into your agent. Change the prompt in{" "}
                <SettingsPlaceLink
                  section="github"
                  place={PROMPT_SETTINGS_PLACE}
                  onBeforeOpen={close}
                />
                .
              </span>
            )}
          </div>
          {command?.kind !== "none" && (
            <CommandRunLine
              target={pullRequestTarget(target)}
              press={command}
              onClipboard={onClipboard}
              prompt={null}
            />
          )}
          {prepared.historyNotice !== null && (
            <p id="pull-request-history-notice" className="text-xs text-text-muted">
              {prepared.historyNotice}
            </p>
          )}
          <button
            type="button"
            aria-expanded={promptShown}
            className="flex items-center gap-1 self-start rounded-md py-0.5 pr-2 text-xs text-text-muted outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            onClick={() => setPromptShown(!promptShown)}
          >
            <ChevronRight
              aria-hidden="true"
              className={cn(
                "size-3.5 transition-transform duration-(--duration-fast)",
                promptShown && "rotate-90",
              )}
            />
            {promptShown ? "Hide prompt" : "Show prompt"}
          </button>
          {promptShown && (
            <p className="font-mono text-code leading-5 break-words whitespace-pre-wrap text-foreground [font-variant-ligatures:none] select-text">
              {prepared.prompt}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

type Unanswered = { failure: GitHubFailure };

function baseNote(
  from: BaseSuggestion["from"] | null,
  remote: string,
  base: string | null,
  unanswered: Unanswered | null,
): string {
  const compared =
    base === null
      ? ""
      : ` Fetched with the pull request; your agent compares against ${remote}/${base}.`;
  const why =
    unanswered === null ? "" : ` (Not from GitHub: ${githubUncheckedReason(unanswered.failure)}.)`;
  switch (from) {
    case "api":
      return `The branch the pull request targets, from GitHub.${compared}`;
    case "remoteHead":
      return `${remote}'s default branch.${why}${compared}`;
    case "localDefault":
      return `This checkout's default branch. Check it is the one the pull request targets.${why}${compared}`;
    case null:
      return `The branch the pull request targets.${compared}`;
  }
}

type PullRequestHeadingProps = {
  pr: PullRequest;
  info: GitHubPullRequestInfo | null;
};

function PullRequestHeading({ pr, info }: PullRequestHeadingProps): ReactElement {
  const now = useCoarseNow();
  const hint = openPullRequestHint(pr);
  return (
    <div className="flex flex-col gap-1">
      <p className="flex min-w-0 items-center gap-2 text-sm leading-5">
        <GitPullRequest aria-hidden="true" className="size-4 shrink-0 text-text-muted" />
        <TooltipHint content={hint} side="top" align="start">
          <button
            type="button"
            aria-label={hint}
            className="inline-flex shrink-0 items-center gap-1 rounded-sm font-medium text-foreground outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            onClick={() => openPullRequestOnGitHub(pr)}
          >
            {pullRequestName(pr)}
            <ExternalLink aria-hidden="true" className="size-3.5 text-text-faint" />
          </button>
        </TooltipHint>
        {info !== null && (
          <TooltipHint content={info.title} whenTruncated side="top">
            <span className="ml-1.5 min-w-0 truncate text-foreground">{info.title}</span>
          </TooltipHint>
        )}
      </p>
      {info !== null && (
        <p className="pl-6 text-xs leading-5 break-words text-text-muted">
          <SpacedParts parts={pullRequestFacts(info, now)} />
        </p>
      )}
    </div>
  );
}

function worktreeSentence(change: WorktreeChange): string {
  switch (change) {
    case "created":
      return "Worktree made at";
    case "moved":
      return "Worktree moved to the pull request's new head at";
    case "current":
      return "Worktree already up to date at";
  }
}

function CancelButton(): ReactElement {
  const cancel = usePullRequestStore((state) => state.cancel);
  const cancelling = usePullRequestStore((state) => state.cancelling);
  return (
    <Button
      variant="ghost"
      className="shrink-0"
      disabled={cancelling}
      onClick={() => void cancel()}
    >
      {cancelling ? "Cancelling…" : "Cancel"}
    </Button>
  );
}

function CancelNote(): ReactElement | null {
  const cancelling = usePullRequestStore((state) => state.cancelling);
  return cancelling ? (
    <p className="text-xs text-text-muted">
      Stopping. If the worktree is already being checked out, that finishes first, so it is never
      left half-made.
    </p>
  ) : null;
}

function FailureLine({ failure }: { failure: PullRequestFailure }): ReactElement {
  return failure.code === "cancelled" ? (
    <p className="text-sm text-text-muted">{pullRequestFailureMessage(failure)}</p>
  ) : (
    <Problem>{pullRequestFailureMessage(failure)}</Problem>
  );
}

function WorktreesSection(): ReactElement {
  const worktrees = usePullRequestStore((state) => state.worktrees);
  const removing = usePullRequestStore((state) => state.removing);
  const removeFailure = usePullRequestStore((state) => state.removeFailure);
  const removeWorktree = usePullRequestStore((state) => state.removeWorktree);
  const confirmingRemoval = usePullRequestStore((state) => state.confirmingRemoval);
  const askRemove = usePullRequestStore((state) => state.askRemove);
  const cancelRemove = usePullRequestStore((state) => state.cancelRemove);

  return (
    <section className="flex flex-col gap-2">
      <SectionTitle>Worktrees</SectionTitle>
      {worktrees.phase !== "idle" && worktrees.rows.length === 0 ? (
        <p className="text-sm text-text-muted">
          {worktrees.phase === "loading"
            ? "Reading…"
            : "None yet. Each pull request fetched here gets one, kept until you remove it."}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {worktrees.rows.map((row) => (
            <WorktreeRow
              key={row.path}
              row={row}
              removing={removing === row.path}
              disabled={removing !== null}
              failure={
                removeFailure?.path === row.path
                  ? pullRequestFailureMessage(removeFailure.failure)
                  : null
              }
              confirming={confirmingRemoval === row.path}
              onAsk={() => askRemove(row.path)}
              onConfirm={() => void removeWorktree(row.path)}
              onKeep={cancelRemove}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function worktreeState(row: PullRequestWorktree): string | null {
  if (row.checkout === null) {
    return "git does not list this as a worktree of its repository. If it is not needed, delete the folder by hand.";
  }
  if (row.locked !== null) {
    return `Locked by git${row.locked === "" ? "" : ` (${row.locked})`}, so a checkout into it may not have finished. Reviewer leaves it alone.`;
  }
  switch (row.changes) {
    case "uncommitted":
      return "Has uncommitted changes. Reviewer keeps it until they are dealt with.";
    case "commits":
      return "Has commits not on any branch. Reviewer keeps it until they are on one.";
    case "none":
      return row.branch === null ? null : `Switched to the branch ${row.branch}.`;
  }
}

function WorktreeRow({
  row,
  removing,
  disabled,
  failure,
  confirming,
  onAsk,
  onConfirm,
  onKeep,
}: {
  row: PullRequestWorktree;
  removing: boolean;
  disabled: boolean;
  failure: string | null;
  confirming: boolean;
  onAsk: () => void;
  onConfirm: () => void;
  onKeep: () => void;
}): ReactElement {
  const state = worktreeState(row);
  const removable = row.checkout !== null && row.changes === "none" && row.locked === null;
  return (
    <li className="flex flex-col gap-1 py-2">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-foreground">{pullRequestLabel(row.pullRequest)}</p>
          <p className="truncate text-xs text-text-muted" title={row.path}>
            {shortPath(row.path, PATH_MAX)}
          </p>
          {state !== null && <p className="text-xs text-text-faint">{state}</p>}
        </div>
        <OpenNamedPullRequestButton pr={row.pullRequest} />
        {removable && !confirming && (
          <Button
            variant="ghost"
            size="xs"
            className="shrink-0 text-text-muted hover:text-destructive"
            disabled={disabled}
            onClick={onAsk}
          >
            {removing && <Spinner />}
            Remove
          </Button>
        )}
      </div>
      {removable && confirming && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-destructive/5 px-2 py-1.5">
          <p className="min-w-0 flex-1 text-xs text-foreground">
            Delete this worktree&apos;s folder? Its ignored files go with it, such as build output
            or an installed node_modules. The pull request&apos;s commits stay in your repository.
          </p>
          <Button variant="destructive" size="xs" onClick={onConfirm}>
            Remove
          </Button>
          <Button variant="ghost" size="xs" onClick={onKeep}>
            Keep
          </Button>
        </div>
      )}
      {failure !== null && <Problem>{failure}</Problem>}
    </li>
  );
}
