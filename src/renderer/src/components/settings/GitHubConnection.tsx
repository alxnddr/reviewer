import { useState, type ReactElement } from "react";
import { Check, ChevronRight, Copy, ExternalLink, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GitHubTokens } from "@/components/settings/GitHubTokens";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { connectionLine, GH_HOME_URL, type ConnectionAction } from "@/lib/github-connection";
import { cn } from "@/lib/utils";
import { useGitHubStore } from "@/stores/github";
import { usePullRequestFactsStore } from "@/stores/pull-request-facts";
import { useReviewStore } from "@/stores/review";
import { useSettingsStore } from "@/stores/settings";

// Settings ▸ GitHub's first block: how Reviewer reaches GitHub right now, in one sentence, and the
// one thing that changes it (`lib/github-connection.ts` has every state's words). The reader's
// `gh` comes first because it is the way most readers already have: Reviewer runs it to make
// requests as them and never holds its token. A pasted token is the other way, and sits under
// this block behind "Use a token instead" — open on its own while `gh` is not connected, folded
// once it is, since then a token is the exception (another account's organisation, SSO).
//
// **Detection takes seconds.** Main asks the reader's login shell where `gh` is, once, on the
// first GitHub need, so the status can be null when the sheet opens. The block keeps its height
// while it waits — a placeholder sentence and an empty action row in the same boxes — so nothing
// under it moves when the answer lands.
//
// **A new sign-in is acted on at once.** When Check again finds `gh` newly signed in, the open
// reviews of pull requests ask GitHub again, and so does every pull request GitHub hid from a
// stranger — the same thing adding a token does (`GitHubTokens`).

/** Sized for the longest sentence at the sheet's narrowest, so a status arriving or changing does
 * not move the rows below. */
const SENTENCE_BOX = "min-h-[2.75rem]";

export function GitHubConnection(): ReactElement {
  const status = useGitHubStore((state) => state.status);
  const line = status === null ? null : connectionLine(status);
  return (
    <section
      aria-label="GitHub connection"
      className="flex flex-col gap-2 border-b border-border py-3"
    >
      <span className="text-base font-medium text-foreground">GitHub connection</span>
      {/* The id is how `scripts/app-drive.mjs` reads the sentence in the built app. */}
      <p
        id="github-connection-sentence"
        role="status"
        className={cn(
          "max-w-prose text-sm leading-snug",
          SENTENCE_BOX,
          line === null ? "text-text-faint" : "text-foreground",
        )}
      >
        {line === null ? "Finding out how Reviewer reaches GitHub…" : line.sentence}
      </p>
      <div className="flex h-7 items-center gap-2">
        {line?.actions.map((action) => (
          <ActionButton key={action.kind} action={action} />
        ))}
      </div>
    </section>
  );
}

/** One action of the status line. */
function ActionButton({ action }: { action: ConnectionAction }): ReactElement {
  switch (action.kind) {
    case "checkAgain":
      return <CheckAgainButton />;
    case "copyCommand":
      return <CopyCommandButton command={action.command} />;
    case "aboutGh":
      return (
        <Button
          variant="outline"
          size="sm"
          // Through `window.open`, which main hands to `external-links.ts` (https only).
          onClick={() => window.open(GH_HOME_URL, "_blank", "noopener")}
        >
          <ExternalLink />
          About gh
        </Button>
      );
    case "useGh":
      return <UseGhButton />;
    case "forgetToken":
      return <ForgetButton owner={action.owner} />;
  }
}

function CheckAgainButton(): ReactElement {
  const checking = useGitHubStore((state) => state.checking);
  const checkGh = useGitHubStore((state) => state.checkGh);
  const check = (): void => {
    void checkGh().then((signedIn) => {
      if (signedIn) {
        void usePullRequestFactsStore.getState().refreshFailed();
        void useReviewStore.getState().recheckWithToken(null);
      }
    });
  };
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-text-muted"
      disabled={checking}
      onClick={check}
    >
      {checking && <LoaderCircle aria-hidden="true" className="animate-spin" />}
      {checking ? "Checking…" : "Check again"}
    </Button>
  );
}

/** Puts the command on the clipboard, and nothing else: Reviewer never runs it. */
function CopyCommandButton({ command }: { command: string }): ReactElement {
  const { copied, confirm } = useCopyFeedback();
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => void navigator.clipboard.writeText(command).then(confirm, () => {})}
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {copied ? "Copied" : "Copy command"}
      {/* Which command, for a screen reader, after the words on the button: a name that starts
          with the visible label is one a voice-control user can say. */}
      <span className="sr-only">{` ${command}`}</span>
    </Button>
  );
}

/** Turns `useGh` back on — its default, so the stored choice is removed rather than written —
 * then asks main, which finds `gh` again under the changed setting. */
function UseGhButton(): ReactElement {
  const update = useSettingsStore((state) => state.update);
  const load = useGitHubStore((state) => state.load);
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => void update({ useGh: undefined }).then(() => load())}
    >
      Use gh
    </Button>
  );
}

function ForgetButton({ owner }: { owner: string | null }): ReactElement {
  const forget = useGitHubStore((state) => state.forget);
  return (
    <Button
      variant="ghost"
      size="sm"
      className="text-text-muted"
      onClick={() => void forget(owner)}
    >
      Forget token
    </Button>
  );
}

/** The token block, folded under "Use a token instead": open while `gh` is not connected (and
 * while main has not said), folded once it is — until the reader opens or folds it themselves. */
export function GitHubTokenDisclosure(): ReactElement {
  const ghReady = useGitHubStore((state) => state.status?.gh.kind === "ready");
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? !ghReady;
  return (
    <section className="flex flex-col pt-3">
      <button
        type="button"
        aria-expanded={open}
        className="flex items-center gap-1 self-start rounded-md py-1 pr-2 text-base font-medium text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={() => setChosen(!open)}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-4 text-text-muted transition-transform duration-(--duration-fast)",
            open && "rotate-90",
          )}
        />
        Use a token instead
      </button>
      {open && <GitHubTokens />}
    </section>
  );
}
