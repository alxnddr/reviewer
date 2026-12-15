import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
  type RefObject,
} from "react";
import { Check, ChevronRight, Copy, GitPullRequest } from "lucide-react";
import { pullRequestTarget } from "../../../shared/agent-command-ipc";
import type { GitHubFailure } from "../../../shared/github-ipc";
import { connectedLogin } from "../../../shared/github-posting";
import type { BaseSuggestion, WorktreeChange } from "../../../shared/pull-request-ipc";
import { promptFor } from "../../../shared/pull-request-prompt";
import { CommandRunLine } from "@/components/CommandRunLine";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SettingsPlaceLink } from "@/components/GitHubSettingsLink";
import { TooltipHint } from "@/components/ui/tooltip";
import {
  copiesPrompt,
  pressCommand,
  pressPlan,
  runRequest,
  usePressPlan,
} from "@/lib/agent-command-press";
import { dialogRunLine } from "@/lib/agent-command-words";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { githubUncheckedReason } from "@/lib/github-failure-message";
import { reviewedHere } from "@/lib/recent-reviews";
import { queueActionFor } from "@/lib/review-queue";
import { shortSha } from "@/lib/refs";
import { shortPath } from "@/lib/short-path";
import { absoluteTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { useAgentCommandStore, type PressCommand } from "@/stores/agent-command";
import { useGitHubStore } from "@/stores/github";
import {
  refetchRunsFor,
  suggestedBase,
  usePullRequestStore,
  validBase,
  type CheckoutState,
  type DialogPrompt,
  type PreparedState,
} from "@/stores/pull-request";
import type { PullRequest } from "../../../shared/pull-request";
import { useRecentReviewsStore } from "@/stores/recent-reviews";
import { useReviewStore } from "@/stores/review";
import { queueFor, useReviewQueueStore } from "@/stores/review-queue";
import { useSettingsStore } from "@/stores/settings";
import {
  CancelButton,
  CancelNote,
  FailureLine,
  PATH_MAX,
  Spinner,
} from "@/components/PullRequestDialogParts";
import { GITHUB_SETTINGS_PLACE } from "@/lib/github-failure-message";

type FoundCheckout = Extract<CheckoutState, { kind: "found" }>;

type PrepareRun = {
  run: (event: FormEvent) => void;
  copy: (text: string) => void;
  copied: boolean;
  onClipboard: boolean;
  command: PressCommand | null;
};

function usePrepareRun(target: PullRequest | null, validated: string | null): PrepareRun {
  const prepare = usePullRequestStore((state) => state.prepare);
  const info = usePullRequestStore((state) => state.info);
  const githubStatus = useGitHubStore((state) => state.status);
  const template = useSettingsStore((state) => state.resolved.pullRequestPrompt);
  const queueEntry = useReviewQueueStore((state) => state.entry);
  const refreshPullRequestHeads = useReviewStore((state) => state.refreshPullRequestHeads);
  const recents = useRecentReviewsStore((state) => state.reviews);
  const runCommand = useAgentCommandStore((state) => state.run);
  const { copied, confirm } = useCopyFeedback();
  const [onClipboard, setOnClipboard] = useState(false);
  const [command, setCommand] = useState<PressCommand | null>(null);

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
    if (target === null || validated === null) {
      return;
    }
    setOnClipboard(false);
    setCommand(null);
    const login = connectedLogin(githubStatus);
    const queue = login === null ? null : queueFor(queueEntry, login);
    const action = queueActionFor(queue?.phase === "loaded" ? queue.value : null, recents, target);
    const prompt: DialogPrompt = (pr, made, history) => promptFor(template, pr, made, history);
    void prepare(prompt).then(async (result) => {
      if (result === null) {
        return;
      }
      void refreshPullRequestHeads(target);
      const loaded = info.phase === "loaded" ? info.info : null;
      const pressed = await pressCommand(
        pressPlan(useAgentCommandStore.getState().status),
        runRequest({
          pr: target,
          action,
          base: validated,
          head: result.result.head,
          title: loaded?.title ?? "",
          author: loaded === null ? null : loaded.author,
          prompt: result.prompt,
          focus: "",
        }),
        runCommand,
      );
      setCommand(pressed);
      // Copy only while the dialog is open: a late fetch must not overwrite the clipboard.
      if (copiesPrompt(pressed) && usePullRequestStore.getState().open) {
        copy(result.prompt);
      }
    });
  };

  return { run, copy, copied, onClipboard, command };
}

export function PrepareSection(): ReactElement | null {
  const target = usePullRequestStore((state) => state.target);
  const checkout = usePullRequestStore((state) => state.checkout);
  const base = usePullRequestStore((state) => state.base);
  const failure = usePullRequestStore((state) => state.failure);
  const prepared = usePullRequestStore((state) => state.prepared);
  const refreshRecents = useRecentReviewsStore((state) => state.refresh);
  useEffect(() => {
    void refreshRecents();
  }, [refreshRecents]);
  const validated = validBase(base);
  const prepareRun = usePrepareRun(target, validated);
  const [promptShown, setPromptShown] = useState(false);
  const resultBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (prepared !== null) {
      resultBox.current?.scrollIntoView({ block: "nearest" });
    }
  }, [prepared, prepareRun.onClipboard]);

  if (target === null || checkout.kind !== "found") {
    return null;
  }

  return (
    <section className="flex flex-col gap-3">
      <BaseForm target={target} checkout={checkout} validated={validated} onRun={prepareRun.run} />
      {failure !== null && <FailureLine failure={failure} />}
      {prepared !== null && (
        <PreparedResult
          boxRef={resultBox}
          target={target}
          prepared={prepared}
          prepareRun={prepareRun}
          promptShown={promptShown}
          onTogglePrompt={() => setPromptShown(!promptShown)}
        />
      )}
    </section>
  );
}

type BaseFormProps = {
  target: PullRequest;
  checkout: FoundCheckout;
  validated: string | null;
  onRun: (event: FormEvent) => void;
};

function BaseForm({ target, checkout, validated, onRun }: BaseFormProps): ReactElement {
  const base = usePullRequestStore((state) => state.base);
  const setBase = usePullRequestStore((state) => state.setBase);
  const busy = usePullRequestStore((state) => state.busy);
  const info = usePullRequestStore((state) => state.info);
  const overviewFetching = usePullRequestStore((state) =>
    refetchRunsFor(state.refetch, state.target),
  );
  const plan = usePressPlan();
  const preparing = busy === "preparing";
  return (
    <form className="flex flex-col gap-1.5" onSubmit={onRun}>
      <TooltipHint
        content={baseNote({
          from: suggestedBase(checkout.suggested, info)?.from ?? null,
          remote: checkout.checkout.remote,
          base: validated,
          unanswered: info.phase === "failed" ? { failure: info.failure } : null,
        })}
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
          {preparing && <Spinner />}
          {preparing ? "Fetching…" : "Fetch and make worktree"}
        </Button>
        {preparing && <CancelButton />}
        {!preparing && <OpenExistingReview target={target} />}
      </div>
      {preparing && <CancelNote />}
      {plan.kind === "run" && !preparing && (
        <p className="text-xs text-text-muted">{dialogRunLine(plan)}</p>
      )}
      {overviewFetching && (
        <p className="text-xs text-text-muted">
          The overview is fetching this pull request&apos;s new commits. Fetch here once it is done.
        </p>
      )}
    </form>
  );
}

function OpenExistingReview({ target }: { target: PullRequest }): ReactElement | null {
  const recents = useRecentReviewsStore((state) => state.reviews);
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);
  const close = usePullRequestStore((state) => state.close);
  const reviewed = reviewedHere(recents, target);
  if (reviewed === null) {
    return null;
  }
  return (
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
  );
}

type PreparedResultProps = {
  boxRef: RefObject<HTMLDivElement | null>;
  target: PullRequest;
  prepared: PreparedState;
  prepareRun: PrepareRun;
  promptShown: boolean;
  onTogglePrompt: () => void;
};

function PreparedResult({
  boxRef,
  target,
  prepared,
  prepareRun,
  promptShown,
  onTogglePrompt,
}: PreparedResultProps): ReactElement {
  const close = usePullRequestStore((state) => state.close);
  const { copy, copied, onClipboard, command } = prepareRun;
  return (
    <div
      ref={boxRef}
      id="pull-request-result"
      className="flex flex-col gap-2 rounded-xl bg-muted p-3"
    >
      <TooltipHint content={prepared.result.worktree} side="top" align="start">
        <p className="flex min-w-0 items-start gap-2 text-sm text-foreground">
          <GitPullRequest aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-text-muted" />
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
              place={GITHUB_SETTINGS_PLACE}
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
        <p className="text-xs text-text-muted">{prepared.historyNotice}</p>
      )}
      <button
        type="button"
        aria-expanded={promptShown}
        className="flex items-center gap-1 self-start rounded-md py-0.5 pr-2 text-xs text-text-muted outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={onTogglePrompt}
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
  );
}

type Unanswered = { failure: GitHubFailure };

type BaseNoteInput = {
  from: BaseSuggestion["from"] | null;
  remote: string;
  base: string | null;
  unanswered: Unanswered | null;
};

function baseNote({ from, remote, base, unanswered }: BaseNoteInput): string {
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
