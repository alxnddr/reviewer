import type { ReactElement } from "react";
import { ExternalLink } from "lucide-react";
import { ConnectSteps } from "@/components/ConnectSteps";
import type { AccountView } from "@/lib/github-connection";

// The start tab's way in to GitHub, in the place the pull requests will appear: what gh is, that
// Reviewer never reads its token, and the two commands to type, a passed step ticked. There is no
// Check again: the window asks main about gh again when it comes back to the front, which is the
// moment after the reader typed the command in Terminal.

const ABOUT_GH = "https://cli.github.com";

type ConnectGitHubProps = {
  view: Extract<AccountView, { kind: "steps" } | { kind: "exposed" }>;
  /** A short window: no ghost rows and no About link. */
  compact: boolean;
};

export function ConnectGitHub({ view, compact }: ConnectGitHubProps): ReactElement {
  if (view.kind === "exposed") {
    return <p className="mt-2 text-[13.5px] leading-relaxed text-text-muted">{view.sentence}</p>;
  }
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
        <ConnectSteps install={view.install} signIn={view.signIn} />
        <div className="mt-3.5 flex items-center gap-1.5 text-xs text-text-faint">
          {view.note === null ? "" : `${view.note} `}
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
