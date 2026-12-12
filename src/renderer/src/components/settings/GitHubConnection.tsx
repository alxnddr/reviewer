import type { ReactElement } from "react";
import { Check, Copy, ExternalLink, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCopyFeedback } from "@/lib/copy-feedback";
import { connectionLine, GH_HOME_URL, type ConnectionAction } from "@/lib/github-connection";
import { recheckGitHubConnection } from "@/lib/github-recheck";
import { cn } from "@/lib/utils";
import { useGitHubStore } from "@/stores/github";
import { useSettingsStore } from "@/stores/settings";

// Settings ▸ GitHub's first block: how Reviewer reaches GitHub right now, in one sentence, and the
// one thing that changes it (`lib/github-connection.ts` has every state's words). The reader's
// `gh` comes first because it is the way most readers already have: Reviewer runs it to make
// requests as them and never holds its token. What is drawn under it in each state is
// `lib/github-settings-tab.ts`'s (`GitHubTab.tsx` draws it).
//
// **No heading.** The tab and the section's eyebrow already say GitHub; a "GitHub connection"
// heading over the sentence said it a third time and pushed the one line the reader came for
// down a row.
//
// **Check again is a text link, flush with the sentence**, and so is Forget token. Check again is
// the quiet second action in most states and the only one when gh works, and as a ghost button its padding set it a few pixels in
// from the sentence's left edge, where it read as misaligned rather than as a link.
//
// **Detection takes seconds.** Main asks the reader's login shell where `gh` is, once, on the
// first GitHub need, so the status can be null when the sheet opens. While it waits the block
// draws a one-line placeholder sentence and keeps the action row's height empty, so the common
// answer — connected, one line and Check again — lands without moving the rows under it. A longer
// sentence moves them by the lines it wraps to, once; reserving those lines for every state drew
// an empty line between "Connected through gh" and its button.
//
// **A new sign-in is acted on at once.** Check again, and Use gh, go through
// `lib/github-recheck.ts`: when `gh` is newly signed in, the open reviews of pull requests ask
// GitHub again, and so does every pull request GitHub hid from a stranger — the same thing adding
// a token does (`GitHubTokens`).

type GitHubConnectionProps = {
  /** Whether anything is drawn under the block: then a rule separates it from that. */
  ruled: boolean;
};

export function GitHubConnection({ ruled }: GitHubConnectionProps): ReactElement {
  const status = useGitHubStore((state) => state.status);
  const line = status === null ? null : connectionLine(status);
  return (
    <section
      aria-label="GitHub connection"
      className={cn("flex flex-col gap-2 py-3", ruled && "border-b border-border")}
    >
      {/* The id is how `scripts/app-drive.mjs` reads the sentence in the built app. */}
      <p
        id="github-connection-sentence"
        role="status"
        className={cn(
          "max-w-prose text-sm leading-snug",
          line === null ? "text-text-faint" : "text-foreground",
        )}
      >
        {line === null ? "Finding out how Reviewer reaches GitHub…" : line.sentence}
      </p>
      {/* The row's height is held while main has not answered, and dropped only for a line that
          offers nothing (an exposed run), so the common answer lands without moving the rows. */}
      {(line === null || line.actions.length > 0) && (
        <div className="flex h-7 items-center gap-3">
          {line?.actions.map((action) => (
            <ActionButton key={action.kind} action={action} />
          ))}
        </div>
      )}
    </section>
  );
}

/** The quiet actions (Check again, Forget token): text links, flush with the sentence. */
const QUIET_LINK =
  "inline-flex items-center gap-1.5 rounded-sm text-sm text-text-muted underline decoration-border underline-offset-2 outline-none hover:text-foreground hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:no-underline";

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
          About gh
          <ExternalLink data-icon="inline-end" />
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
  const check = (): void => {
    void recheckGitHubConnection();
  };
  return (
    <button type="button" className={QUIET_LINK} disabled={checking} onClick={check}>
      {checking && <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />}
      {checking ? "Checking…" : "Check again"}
    </button>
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
 * then has main find `gh` again under the changed setting. */
function UseGhButton(): ReactElement {
  const update = useSettingsStore((state) => state.update);
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => void update({ useGh: undefined }).then(() => recheckGitHubConnection())}
    >
      Use gh
    </Button>
  );
}

function ForgetButton({ owner }: { owner: string | null }): ReactElement {
  const forget = useGitHubStore((state) => state.forget);
  return (
    <button type="button" className={QUIET_LINK} onClick={() => void forget(owner)}>
      Forget token
    </button>
  );
}
