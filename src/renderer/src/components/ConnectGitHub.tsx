import type { ReactElement } from "react";
import { ExternalLink } from "lucide-react";
import { ConnectSteps } from "@/components/ConnectSteps";
import type { AccountView } from "@/lib/github-connection";

const ABOUT_GH = "https://cli.github.com";

type ConnectGitHubProps = {
  view: Extract<AccountView, { kind: "steps" } | { kind: "exposed" }>;
  compact: boolean;
};

export function ConnectGitHub({ view, compact }: ConnectGitHubProps): ReactElement {
  if (view.kind === "exposed") {
    return <p className="mt-2 text-base leading-relaxed text-text-muted">{view.sentence}</p>;
  }
  return (
    <div className="mt-2 rounded-xl border border-border bg-background px-[22px] pt-5 pb-4">
      <h3 className="mb-1 text-title font-semibold text-foreground">
        See the pull requests waiting on you
      </h3>
      <p className="mb-2 max-w-[46ch] text-base leading-normal text-muted-foreground">
        Reviewer asks GitHub through gh, GitHub’s command-line tool, as the account you sign in
        with. It never reads your token.
      </p>
      <ConnectSteps install={view.install} signIn={view.signIn} />
      <div className="mt-2 flex items-center gap-1.5 text-xs text-text-faint">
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
  );
}
