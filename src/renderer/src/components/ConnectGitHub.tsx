import type { ReactElement } from "react";
import { Check, ExternalLink } from "lucide-react";
import { useCopyFeedback } from "@/lib/copy-feedback";
import type { StartConnection } from "@/lib/start-connection";
import { cn } from "@/lib/utils";

// The start tab's way in to GitHub, in the place the pull requests will appear: what gh is, that
// Reviewer never reads its token, and the two commands to type, a passed step ticked. There is no
// Check again: the start tab asks main about gh again when the window comes back to the front,
// which is the moment after the reader typed the command in Terminal.

const ABOUT_GH = "https://cli.github.com";

type ConnectGitHubProps = {
  connection: Exclude<StartConnection, { kind: "connected" } | { kind: "unknown" }>;
  /** A short window: no ghost rows and no About link. */
  compact: boolean;
};

export function ConnectGitHub({ connection, compact }: ConnectGitHubProps): ReactElement {
  if (connection.kind === "unavailable") {
    return (
      <p className="mt-2 text-[13.5px] leading-relaxed text-text-muted">
        This run of Reviewer does not use gh, so it cannot list your pull requests.
      </p>
    );
  }
  const installed = connection.kind === "notSignedIn";
  return (
    <>
      <div className="mt-2 rounded-xl bg-muted px-[22px] pt-[22px] pb-[18px]">
        <h3 className="mb-1 text-[15px] font-semibold text-foreground">
          See the pull requests waiting on you
        </h3>
        <p className="mb-3.5 max-w-[46ch] text-[13.5px] leading-normal text-text-muted">
          Reviewer asks GitHub through gh, GitHub’s command-line tool, as the account you sign in
          with. It never reads your token.
        </p>
        <div className="flex flex-col gap-2">
          <Step
            n={1}
            label={
              connection.kind === "notInstalled" && connection.tooOld ? "Update gh" : "Install gh"
            }
            done={installed}
            command={
              connection.kind === "notInstalled" && connection.tooOld
                ? "brew upgrade gh"
                : "brew install gh"
            }
          />
          <Step n={2} label="Sign in to GitHub" done={false} command="gh auth login" />
        </div>
        <div className="mt-3.5 flex items-center gap-1.5 text-xs text-text-faint">
          {installed && "gh is installed but not signed in. "}
          Reviewer notices on its own when you’re done.
          {!compact && (
            <a
              href={ABOUT_GH}
              className="ml-auto inline-flex items-center gap-1 rounded-sm text-text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              About gh
              <ExternalLink aria-hidden="true" className="size-3" />
            </a>
          )}
        </div>
      </div>
      {!compact && <GhostRows />}
    </>
  );
}

function Step({
  n,
  label,
  done,
  command,
}: {
  n: number;
  label: string;
  done: boolean;
  command: string;
}): ReactElement {
  const { copied, confirm } = useCopyFeedback();
  return (
    <div className="grid grid-cols-[22px_1fr_auto] items-center gap-2.5">
      <span
        className={cn(
          "grid size-5 place-items-center rounded-full text-[11px] font-semibold",
          done
            ? "bg-diff-add-fg text-background"
            : "border-[1.5px] border-border-strong text-text-muted",
        )}
      >
        {done ? <Check aria-hidden="true" className="size-3" strokeWidth={3} /> : n}
      </span>
      <span
        className={cn(
          "text-[13.5px]",
          done ? "text-text-muted line-through decoration-text-muted/50" : "text-foreground",
        )}
      >
        {label}
      </span>
      {!done && (
        <span className="inline-flex items-center gap-2 rounded-[7px] border border-border bg-popover py-[3px] pr-1 pl-[9px] font-mono text-xs text-foreground">
          <span className="select-text">{command}</span>
          <button
            type="button"
            aria-label={`Copy ${command}`}
            onClick={() => {
              navigator.clipboard.writeText(command).then(confirm, () => {});
            }}
            className="rounded-[5px] px-1.5 py-0.5 font-sans text-[11.5px] text-text-muted outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </span>
      )}
    </div>
  );
}

/** Where the rows will be, faint: the panel stands in their place. */
function GhostRows(): ReactElement {
  return (
    <div aria-hidden="true" className="mt-[18px] opacity-55">
      {["62%", "48%", "55%"].map((width) => (
        <div key={width}>
          <div className="mt-3.5 mb-1.5 h-2.5 rounded-full bg-border" style={{ width }} />
          <div className="h-2 w-2/5 rounded-full bg-border" />
        </div>
      ))}
    </div>
  );
}
