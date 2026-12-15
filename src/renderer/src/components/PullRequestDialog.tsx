import { type FormEvent, type ReactElement } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { ExternalLink, FolderGit2, GitPullRequest } from "lucide-react";
import type { GitHubPullRequestInfo } from "../../../shared/github-ipc";
import { type PullRequest } from "../../../shared/pull-request";
import { SpacedParts } from "@/components/SpacedParts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TooltipHint } from "@/components/ui/tooltip";
import { openPullRequestOnGitHub } from "@/lib/open-on-github";
import { pullRequestInputMessage } from "@/lib/pull-request-failure-message";
import { readPullRequestInput } from "@/lib/pull-request-input";
import { openPullRequestHint, pullRequestFacts, pullRequestName } from "@/lib/pull-request-names";
import { shortPath } from "@/lib/short-path";
import { useCoarseNow } from "@/lib/use-coarse-now";
import { refetchRunsFor, usePullRequestStore } from "@/stores/pull-request";
import {
  CancelButton,
  FailureLine,
  PATH_MAX,
  Problem,
  Spinner,
} from "@/components/PullRequestDialogParts";
import { PrepareSection } from "@/components/PullRequestPrepare";
import { WorktreesSection } from "@/components/PullRequestWorktrees";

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
        {/* These ids are read by scripts/app-drive-github.mjs. */}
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
