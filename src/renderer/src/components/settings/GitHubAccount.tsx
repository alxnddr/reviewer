import type { ReactElement } from "react";
import { ConnectSteps } from "@/components/ConnectSteps";
import { GH_SWITCH } from "@/lib/gh-commands";
import { accountView } from "@/lib/github-connection";
import { useGitHubStore } from "@/stores/github";

// Settings ▸ GitHub's Account: who Reviewer asks GitHub as, or the two steps to it
// (`lib/github-connection.ts`'s `accountView` decides which, and words them). A step offers its
// command to copy and type in Terminal; Reviewer never runs one. There is no Check again: main
// detects gh again whenever the window comes to the front while gh is not connected, and each
// time this sheet opens, so the step is ticked when the reader comes back from Terminal.
//
// The sentence's id (`github-connection-sentence`) is how `scripts/app-drive.mjs` reads the state
// in the built app.

export function GitHubAccount({ description }: { description: string }): ReactElement {
  const status = useGitHubStore((state) => state.status);
  const view = accountView(status);
  return (
    <section aria-label="Account" className="flex flex-col gap-2 py-3">
      <span className="text-base font-medium text-foreground">Account</span>
      {(() => {
        switch (view.kind) {
          case "detecting":
            return (
              <p id="github-connection-sentence" role="status" className="text-sm text-text-faint">
                Looking for gh…
              </p>
            );
          case "connected":
            return (
              <div className="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-sm font-medium text-primary"
                >
                  {view.login.slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0">
                  <p
                    id="github-connection-sentence"
                    role="status"
                    className="text-base text-foreground"
                  >
                    Signed in as {view.login}
                  </p>
                  <p className="text-sm text-text-muted">
                    Through gh. To use another account, run{" "}
                    <code className="font-mono text-[13px]">{GH_SWITCH}</code> in Terminal.
                  </p>
                </div>
              </div>
            );
          case "steps":
            return (
              <div className="flex flex-col gap-3 rounded-lg bg-foreground/[0.04] px-4 py-3.5">
                <p className="max-w-prose text-sm leading-snug text-text-muted">{description}</p>
                <ConnectSteps install={view.install} signIn={view.signIn} />
                <p
                  id="github-connection-sentence"
                  role="status"
                  className="text-xs text-text-faint"
                >
                  {view.note === null ? "" : `${view.note} `}Reviewer notices on its own when
                  you&apos;re done.
                </p>
              </div>
            );
          case "exposed":
            return (
              <p
                id="github-connection-sentence"
                role="status"
                className="max-w-prose text-sm leading-snug text-foreground"
              >
                {view.sentence}
              </p>
            );
        }
      })()}
    </section>
  );
}
