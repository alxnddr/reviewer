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
  RefreshCw,
} from "lucide-react";
import type {
  GitHubFailure,
  GitHubInboxItem,
  GitHubPullRequestInfo,
} from "../../../shared/github-ipc";
import { pullRequestLabel, pullRequestUrl, type PullRequest } from "../../../shared/pull-request";
import type {
  BaseSuggestion,
  PullRequestFailure,
  PullRequestWorktree,
  WorktreeChange,
} from "../../../shared/pull-request-ipc";
import type { RecentReview } from "../../../shared/review-ipc";
import { githubLogin } from "../../../shared/settings";
import { CommandRunLine } from "@/components/CommandRunLine";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { OpenNamedPullRequestButton } from "@/components/OpenOnGitHub";
import { SettingsPlaceLink, WithSettingsLink } from "@/components/GitHubSettingsLink";
import { TooltipHint } from "@/components/ui/tooltip";
import { copiesPrompt, pressCommand, pressPlan, runRequest } from "@/lib/agent-command-press";
import { dialogRunLine } from "@/lib/agent-command-words";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { inboxWho, readerFor, type GitHubReader } from "@/lib/github-connection";
import {
  GITHUB_SETTINGS_PLACE,
  githubUncheckedReason,
  inboxFailureMessage,
} from "@/lib/github-failure-message";
import { openPullRequestOnGitHub } from "@/lib/open-on-github";
import {
  pullRequestFailureMessage,
  pullRequestInputMessage,
} from "@/lib/pull-request-failure-message";
import { readPullRequestInput } from "@/lib/pull-request-input";
import {
  openPullRequestHint,
  pullRequestFactsLine,
  pullRequestName,
} from "@/lib/pull-request-names";
import { reviewedHere } from "@/lib/recent-reviews";
import { queueActionFor, queuePrompt } from "@/lib/review-queue";
import { shortSha } from "@/lib/refs";
import { shortPath } from "@/lib/short-path";
import { absoluteTime, shortAge } from "@/lib/relative-time";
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

// File ▸ Review Pull Request… (⇧⌘P): someone else's pull request, made ready for the reader's
// own agent (`next-features.md`, B3). Paste its address; the dialog finds a checkout of its
// repository the app already knows (or asks for one, or — as a last resort — clones one),
// fetches the pull request into it with the reader's own git credentials, gives it a worktree,
// and copies a prompt that tells the agent where to review and how to hand the findings back.
// The agent is the reader's to run: Reviewer prepares the checkout and hands over words. Those
// words name the pull request's history, a file main writes once the worktree is made
// (`stores/pull-request.ts`'s `promptHistoryFor`); when it cannot be written the prompt says there
// is none and the result says so in one line. Show prompt draws the text that was copied, the
// history's path in it. With the reader's command saved, the fetch runs it instead of copying
// (`lib/agent-command-press.ts`, the queue's and the overview's rule too): a muted line under the
// button says so before the press, and the result draws how the run went (`CommandRunLine`).
//
// **Two ways in, one dialog.** It lives in File and the `?` sheet, and the start screen's queue
// opens it on a pull request when a row's Review cannot go straight through (no base from
// GitHub, no checkout known): the row then hands over its address (`setInput`, `locate`), the
// paste's own path. The screen draws no button that opens it empty (`StartScreen.tsx`).
//
// **The inbox is for a reader without gh.** While gh is ready the start screen draws the
// reader's queue, GitHub's answer as them, banded and joined with the reviews here, so a second
// list of the same pull requests here would only disagree with it; `InboxSection` draws nothing
// then. A reader who gave Settings only a username has no queue (a public search cannot say
// which pull requests are theirs to act on), and the inbox below is still their list.
//
// **The slab, not the glass lens** (`ui/dialog.tsx`): this asks questions — which pull request,
// which base — and is dismissed once answered. Sized like Settings rather than the default
// card, because it carries a list.
//
// **One column of sections, in the order the work goes:** the address, then the checkout it
// resolved to and the base to compare against, then the prepared worktree and its prompt, then
// the inbox of pull requests waiting on the reader (B5, without gh only), then every worktree made so far with
// the way to remove each. Pasting stays the first thing and the list it fills sits under it: a
// row picked from the inbox takes the paste's own path (`setInput`, then `locate`), so the two
// cannot diverge.
//
// **GitHub as a refinement.** The inbox and the pull request's title, state, author and branches
// come from GitHub's API (`main/github/`). The inbox is asked without a sign-in, by the username
// in Settings: public repositories only, which it then says in one quiet line. The pull request's own lookup uses whatever main has for its owner — a
// token the reader pasted, or their `gh` — so a private repository's title and base can come back
// too; without either it is anonymous, as before. Nothing in the flow waits on either — a
// private repository's pull request is pasted and fetched with the reader's own git credentials
// exactly as before, with the base guessed locally and a line saying why GitHub did not answer.
//
// Sections read the store (`stores/pull-request.ts`), the rail's rule (`ReviewRail.tsx`): each
// is mounted once and names its own state; a worktree row is drawn per item and takes props.
//
// **Every pull request named here opens on GitHub.** The one found is drawn the way the overview
// draws it, its name as the link and GitHub's facts under it (`pullRequestName`,
// `pullRequestFactsLine`, so the two cannot spell it apart); an inbox row and a worktree row carry
// an icon beside the name. Beside, never instead: an inbox row's click still looks the pull
// request up, and the icon is its own button next to the row's, not one nested in it. The result
// after a fetch has no Open on GitHub of its own: it was the third way to the same page in one
// dialog, under the name that already links there.
//
// **The result fits the smallest window.** After a fetch the reader wants two facts, that the
// worktree is made and that the prompt is on the clipboard, and both must be in view at 800×500.
// So paths are one line (`lib/short-path.ts`, the whole path on hover), the sha is seven
// characters as everywhere else, the base branch's explanation is the label's tooltip rather
// than two lines under the field, and the prompt, already on the clipboard, is folded behind Show
// prompt instead of printed in full in the code font.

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
          <InboxSection />
          <WorktreesSection />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A section's heading, in the settings sheet's register. */
function SectionTitle({ children }: { children: ReactNode }): ReactElement {
  return (
    <h3 className="text-xs font-medium tracking-wide text-text-muted uppercase">{children}</h3>
  );
}

/** A sentence that explains a refusal, under the control it is about. */
function Problem({ children }: { children: ReactNode }): ReactElement {
  return (
    <p role="alert" className="text-sm leading-snug text-destructive">
      {children}
    </p>
  );
}

/** The most characters a path is drawn with (`lib/short-path.ts`): one line beside the checkout's
 * remote and Use another…, and inside the result's sentence, at the smallest window. */
const PATH_MAX = 44;

/** Where the prompt template is, as the clipboard sentence names it. */
const PROMPT_SETTINGS_PLACE = "Settings ▸ Pull requests";

function Spinner(): ReactElement {
  return <LoaderCircle aria-hidden="true" className="animate-spin" />;
}

/** The address field. Read as it is typed, so a problem is named before anything is asked of
 * main; Enter or Find looks the checkout up. */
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

/** Where the pull request will be fetched: the checkout found (with its remote, and the base to
 * compare against), or — when none is known — the two ways to name one. */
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
  // A failure before any checkout is known (a located directory refused, a clone that failed)
  // is told here; once one is known, the prepare section owns the failures.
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
            {/* The ids here are how `scripts/app-drive-github.mjs` reads the dialog in the built app. */}
            <p
              id="pull-request-checkout"
              className="min-w-0 flex-1 truncate text-sm text-foreground"
            >
              {shortPath(checkout.checkout.repo.path, PATH_MAX)}
              <span className="text-text-muted"> · remote {checkout.checkout.remote}</span>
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
            {/* The fallback, never the default: a second copy of a repository the reader
                already has somewhere is worse than being asked where it is. */}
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
          {/* Accurate about what "partial" saves: the clone's own checkout of the default
              branch downloads every file there; what waits is every *other* version's
              contents — the pull request's changed files arrive when its worktree is made. */}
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

/** The base, the fetch, and what came of it: the worktree and the prompt, copied the moment it
 * exists. One component for the button and the result so the one copy flash
 * (`useCopyFeedback`) answers both the automatic copy and the Copy button after it. */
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
  const reviewTemplate = useSettingsStore((state) => state.resolved.pullRequestPrompt);
  const reReviewTemplate = useSettingsStore((state) => state.resolved.pullRequestReReviewPrompt);
  const queueEntry = useReviewQueueStore((state) => state.entry);
  const refreshPullRequestHeads = useReviewStore((state) => state.refreshPullRequestHeads);
  const openReviewByPath = useReviewStore((state) => state.openReviewByPath);
  const close = usePullRequestStore((state) => state.close);
  const recents = useRecentReviewsStore((state) => state.reviews);
  // The status is selected and the plan derived here: a selector that builds an object would hand
  // React a new snapshot on every read, which loops.
  const plan = pressPlan(useAgentCommandStore((state) => state.status));
  const runCommand = useAgentCommandStore((state) => state.run);
  const { copied, confirm } = useCopyFeedback();
  // Whether the automatic copy landed, so the line over the prompt says so only when it did.
  const [onClipboard, setOnClipboard] = useState(false);
  // What became of the reader's command on the last fetch here (`lib/agent-command-press.ts`).
  const [command, setCommand] = useState<PressCommand | null>(null);
  // The prompt is on the clipboard already; reading it is the exception, so it starts folded.
  const [promptShown, setPromptShown] = useState(false);
  const resultBox = useRef<HTMLDivElement>(null);
  // The worktree lands at the foot of a body that scrolls, under everything the reader filled in
  // to get there; at a small window the result (the worktree made, Copy, the clipboard sentence)
  // would sit under the dialog's edge. It is brought into view whole when it appears, and again
  // when the clipboard sentence lands in it a moment later, which at a narrow dialog wraps its row
  // onto a second line. Not when the prompt is unfolded: then the reader is scrolling it.
  useEffect(() => {
    if (prepared !== null) {
      resultBox.current?.scrollIntoView({ block: "nearest" });
    }
  }, [prepared, onClipboard]);

  if (target === null || checkout.kind !== "found") {
    return null;
  }
  const validated = validBase(base);
  // A review of this pull request is already among the recents: opening it is beside fetching
  // again, never instead of it — the pull request may have moved since.
  const reviewed = reviewedHere(recents, target);

  const copy = (text: string): void => {
    navigator.clipboard.writeText(text).then(
      () => {
        setOnClipboard(true);
        confirm();
      },
      // A refused clipboard costs the check and the line; the prompt is on screen to select.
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
    // The prompt the queue's row would copy for this pull request (`queueActionFor`): its
    // re-review since the commit an earlier review read, else a first review. From the queue as it
    // stands for the login gh is signed in as, so a queue that is not loaded is a first review.
    const login = githubStatus?.gh.kind === "ready" ? githubStatus.gh.login : null;
    const queue = login === null ? null : queueFor(queueEntry, login);
    const action = queueActionFor(queue?.phase === "loaded" ? queue.value : null, recents, target);
    const prompt: DialogPrompt = (pr, made, history) =>
      queuePrompt(action, pr, validated, made, history, {
        review: reviewTemplate,
        reReview: reReviewTemplate,
      });
    void prepare(prompt).then(async (result) => {
      if (result === null) {
        return;
      }
      // An open review of this pull request now has a newer head to warn about.
      void refreshPullRequestHeads(target);
      const title = info.phase === "loaded" ? info.info.title : "";
      const author = info.phase === "loaded" ? info.info.author : null;
      // The reader's command runs instead of the copy when one is saved; a refused run falls back
      // to the copy (`lib/agent-command-press.ts`, the queue's and the callout's rule too).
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
        }),
        runCommand,
      );
      setCommand(pressed);
      // Copied only into a dialog that is still up: a fetch left running behind a closed dialog
      // must not overwrite the clipboard minutes later, under whatever the reader copied since.
      // The prompt waits in the dialog, with its Copy, for when they reopen it.
      if (copiesPrompt(pressed) && usePullRequestStore.getState().open) {
        copy(result.prompt);
      }
    });
  };

  return (
    <section className="flex flex-col gap-3">
      <form className="flex flex-col gap-1.5" onSubmit={run}>
        {/* The explanation is the label's tooltip: two lines under the field pushed the result
            under the dialog's edge at the smallest window, and the field is right far more
            often than it needs explaining. The dotted underline says there is more to read. */}
        <TooltipHint
          content={baseNote(
            suggestedBase(checkout.suggested, info)?.from ?? null,
            checkout.checkout.remote,
            validated,
            info.phase === "failed"
              ? { failure: info.failure, reader: readerFor(githubStatus, target.owner) }
              : null,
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
            className="font-mono md:text-[13px]"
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
        {/* Said before the press, because the press no longer copies once a command runs. */}
        {plan.kind === "run" && busy !== "preparing" && (
          <p className="text-xs text-text-muted">{dialogRunLine(plan.name)}</p>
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
          className="flex flex-col gap-2 rounded-lg border border-border p-3"
        >
          <TooltipHint content={prepared.result.worktree} side="top" align="start">
            {/* The sentence may wrap ("already up to date" is long); the path inside it may not,
                and the sha is never cut. */}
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
                , at <span className="font-mono text-[13px]">{shortSha(prepared.result.head)}</span>
                .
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
                  section="pullRequests"
                  place={PROMPT_SETTINGS_PLACE}
                  onBeforeOpen={close}
                />
                .
              </span>
            )}
          </div>
          {/* What the reader's command came to, when this fetch ran it or fell back from it, or
              this pull request's run started from the queue. */}
          {command?.kind !== "none" && (
            <CommandRunLine
              pr={target}
              press={command}
              onClipboard={onClipboard}
              // The result's own Copy prompt is beside it already.
              prompt={null}
            />
          )}
          {/* The prompt was still built and copied; this says it names no history file
              (`lib/prompt-history.ts`). */}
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
            {/* A verb, so it says what a click does now; the chevron says which way it is. */}
            {promptShown ? "Hide prompt" : "Show prompt"}
          </button>
          {/* Ligatures off for the reason the Settings field gives (`TextControl`). */}
          {promptShown && (
            <p className="font-mono text-[13px] leading-5 break-words whitespace-pre-wrap text-foreground [font-variant-ligatures:none] select-text">
              {prepared.prompt}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** GitHub's failure to answer about the pull request, and who it was asked as. */
type Unanswered = { failure: GitHubFailure; reader: GitHubReader };

/** Where the prefilled base came from, said plainly — unless GitHub said, it is the one guess
 * in the dialog — and the name the prompt will give it: the remote-tracking branch the fetch
 * refreshes. When GitHub was asked and did not answer, the guess says why it is a guess, for
 * whoever it was asked as. */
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
    unanswered === null
      ? ""
      : ` (Not from GitHub: ${githubUncheckedReason(unanswered.failure, unanswered.reader)}.)`;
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
  /** What GitHub said of it, or null while it has not (or would not). */
  info: GitHubPullRequestInfo | null;
};

/** The pull request found, as the overview names it: its name as the link to it on GitHub, then
 * GitHub's title, and under them what GitHub says of it (state, author, branches), so the reader
 * sees they pasted the one they meant before anything is fetched. The name and the facts line
 * are `lib/pull-request-names.ts`'s, so the dialog and the overview say it alike. */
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
            <span className="min-w-0 truncate text-foreground">
              <span className="text-text-faint">· </span>
              {info.title}
            </span>
          </TooltipHint>
        )}
      </p>
      {info !== null && (
        <p className="pl-6 text-xs leading-5 break-words text-text-muted">
          {pullRequestFactsLine(info, now)}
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

/** Stops the fetch or clone in flight (main lets git clean up, then stops it). A checkout
 * already under way is let finish — a half-made worktree is worse than a late one — so once
 * pressed the button says it is cancelling and the line under the form says why it may take a
 * moment (`CancelNote`). */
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

/** A failure under the control it is about — a cancel quietly, as the reader's own act rather
 * than an error. */
function FailureLine({ failure }: { failure: PullRequestFailure }): ReactElement {
  return failure.code === "cancelled" ? (
    <p className="text-sm text-text-muted">{pullRequestFailureMessage(failure)}</p>
  ) : (
    <Problem>{pullRequestFailureMessage(failure)}</Problem>
  );
}

/** The open public pull requests on GitHub that request the review of the username in Settings
 * (B5), each a row that fills the address and looks it up the way a paste does. Not drawn while
 * the reader's `gh` is signed in: the start screen's queue is that list then (the header says
 * why). Asked without a sign-in when the dialog opens (unless the list is under a minute old) and
 * on Refresh, never on a timer. With no username it is one line pointing at Settings, not an empty
 * list, which would claim nothing is waiting.
 *
 * A row the reader already has a review of says so (`Reviewed here · 2d`), from the recents list
 * re-read as the dialog opens; picking it offers Open existing review beside the fetch. */
function InboxSection(): ReactElement | null {
  const typed = useSettingsStore((state) => githubLogin(state.resolved));
  const status = useGitHubStore((state) => state.status);
  const inbox = usePullRequestStore((state) => state.inbox);
  const refreshInbox = usePullRequestStore((state) => state.refreshInbox);
  const busy = usePullRequestStore((state) => state.busy);
  const setInput = usePullRequestStore((state) => state.setInput);
  const locate = usePullRequestStore((state) => state.locate);
  const close = usePullRequestStore((state) => state.close);
  const recents = useRecentReviewsStore((state) => state.reviews);
  const refreshRecents = useRecentReviewsStore((state) => state.refresh);
  const now = useCoarseNow();
  const ask = inboxWho(status, typed);
  const exposed = (status?.exposedBy.length ?? 0) > 0;
  const who = ask.kind === "ask" ? ask.who : null;

  // Once per opening (the dialog's content mounts with it), and again when whom it asks about
  // changes while it is up — a username typed, `gh` signed in; the store skips a fresh list.
  useEffect(() => {
    if (who !== null) {
      void refreshInbox(who);
    }
  }, [who, refreshInbox]);
  // What the reader has reviewed here, for the rows' marks and the prepare section's Open existing
  // review: a disk read, once per opening, inbox or not.
  useEffect(() => {
    void refreshRecents();
  }, [refreshRecents]);

  // The start screen's queue is this list, with more in it: the section asks nothing.
  if (ask.kind === "queue") {
    return null;
  }
  if (who === null) {
    return (
      <section className="flex flex-col gap-2">
        <SectionTitle>Waiting on your review</SectionTitle>
        <p className="text-sm text-text-muted">
          {ask.kind === "detecting" ? (
            // The line the list's own wait draws, so a reader whose gh turns out signed in sees
            // one wait and then the list, never a false "Connect gh" in between.
            "Asking GitHub…"
          ) : (
            <WithSettingsLink
              text={inboxFailureMessage({ code: "noLogin" }, "", exposed)}
              onBeforeOpen={close}
            />
          )}
        </p>
      </section>
    );
  }

  const current = inbox.phase === "idle" || inbox.who !== who ? null : inbox;
  const rows = current?.rows ?? null;
  const loading = current === null || current.phase === "loading";
  const pick = (pr: PullRequest): void => {
    setInput(pullRequestUrl(pr));
    void locate(pr);
  };

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <SectionTitle>Waiting on your review</SectionTitle>
        <TooltipHint content={`Ask GitHub again for ${who}'s review requests`} side="top">
          <Button
            variant="ghost"
            size="icon-xs"
            className="ml-auto text-text-muted"
            aria-label="Refresh the review requests"
            disabled={loading}
            onClick={() => void refreshInbox(who, { force: true })}
          >
            <RefreshCw className={loading ? "animate-spin" : undefined} />
          </Button>
        </TooltipHint>
      </div>
      {current?.phase === "failed" && (
        // Quiet rather than an alert: the list is an extra, and pasting still works.
        <p className="text-sm text-text-muted">
          <WithSettingsLink
            text={inboxFailureMessage(current.failure, who, exposed)}
            onBeforeOpen={close}
          />
        </p>
      )}
      {rows === null ? (
        loading && <p className="text-sm text-text-muted">Asking GitHub…</p>
      ) : rows.items.length === 0 ? (
        <p className="text-sm text-text-muted">{`Nothing is waiting on ${who}'s review.`}</p>
      ) : (
        <ul className="-mx-2 flex flex-col">
          {rows.items.map((item) => (
            <InboxRow
              key={pullRequestLabel(item.pullRequest)}
              item={item}
              reviewed={reviewedHere(recents, item.pullRequest)}
              now={now}
              disabled={busy !== null}
              onPick={() => pick(item.pullRequest)}
            />
          ))}
        </ul>
      )}
      {/* Counted against GitHub's total, not the rows drawn: a row the app could not act on is
          dropped (`main/github/rest.ts`), so "N of M" would misstate one of the two. */}
      {rows !== null && rows.total > rows.items.length && (
        <p className="text-xs text-text-faint">
          GitHub found {rows.total}; these are the most recently updated.
        </p>
      )}
      {rows?.incomplete === true && (
        <p className="text-xs text-text-faint">
          GitHub&apos;s search ran out of time, so this list may be missing some.
        </p>
      )}
      {/* Asked by a username, the list is what GitHub shows a stranger. A pasted token does not
          change that: main keeps tokens out of the inbox (`main/github/handlers.ts` says why), so
          only gh is offered here, whose queue is on the start screen. */}
      <p className="text-xs text-text-faint">
        <WithSettingsLink
          text={`Public repositories only. Connect gh in ${GITHUB_SETTINGS_PLACE} to see private ones.`}
          onBeforeOpen={close}
        />
      </p>
    </section>
  );
}

/** One pull request waiting on the reader: where it is, what it is called, who opened it and
 * when it last moved — and, faintly, when the reader last reviewed it here. The row is the button
 * that looks it up; the icon after it opens it on GitHub. */
function InboxRow({
  item,
  reviewed,
  now,
  disabled,
  onPick,
}: {
  item: GitHubInboxItem;
  reviewed: RecentReview | null;
  now: Date;
  disabled: boolean;
  onPick: () => void;
}): ReactElement {
  return (
    <li className="flex items-center gap-1">
      <button
        type="button"
        disabled={disabled}
        onClick={onPick}
        className="flex min-w-0 flex-1 items-start gap-3 rounded-md px-2 py-1.5 text-left hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-60"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-foreground">{item.title}</span>
          <span className="block truncate text-xs text-text-muted">
            {pullRequestLabel(item.pullRequest)}
            {item.author !== null && ` · ${item.author}`}
            {item.draft && " · draft"}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end text-xs text-text-faint tabular-nums">
          <span title={absoluteTime(item.updatedAt)}>{shortAge(item.updatedAt, now)}</span>
          {reviewed !== null && (
            <span title={absoluteTime(reviewed.modified)}>
              Reviewed here · {shortAge(reviewed.modified, now)}
            </span>
          )}
        </span>
      </button>
      <OpenNamedPullRequestButton pr={item.pullRequest} />
    </li>
  );
}

/** Every worktree made so far, each with its Remove. */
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

/** What a row says about its worktree when that is anything but "clean, detached, ours": one or
 * two plain sentences, what git says of it and what Reviewer does about it. */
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

/** One worktree. Remove is offered on one that holds nothing only — a worktree with changes or
 * stray commits holds work that is somebody's, and the row says why the button is not there
 * rather than letting main refuse it. Remove asks first, in place: it deletes the directory,
 * and with it the ignored files nothing else counts (a build, an installed `node_modules`). */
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
