import { useState, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import type { GhChoiceRefusal } from "../../../../shared/github-posting";
import { useGitHubStore } from "@/stores/github";
import { usePullRequestFactsStore } from "@/stores/pull-request-facts";
import { useReviewStore } from "@/stores/review";

// Settings ▸ GitHub's "Where gh is": the one row that is not a setting. Main runs that file, so
// main alone keeps the choice, from an open dialog it shows itself (`main/github/gh/chosen-gh.ts`
// says why); this row asks for the dialog (`Choose…`) or for the choice to be forgotten
// (`Reset`), and draws what main's status says. It reads the GitHub store itself rather than
// taking props, as `GitHubConnection` does: the dialog draws it once and it names main's state,
// not the settings store's.
//
// **What it shows** is the file's name and its folder's name — `gh in bin` — with the full path
// on hover only: a path is not something the reader acts on here, and a long one would push the
// button out of the row. A choice that makes gh signed in acts on it the way Check again does.

/** What the row says under its sentence when main refused the file. */
function refusalSentence(refused: GhChoiceRefusal): string {
  switch (refused) {
    case "notFound":
      return "That file is gone. Choose it again.";
    case "notExecutable":
      return "That file isn't a program Reviewer can run. Choose gh itself.";
    case "insideApp":
      return "That file is inside Reviewer's own folder, where other people's pull requests are checked out. Choose a gh you installed.";
  }
}

/** `gh in bin` for `/opt/homebrew/bin/gh`. */
function shortName(path: string): string {
  const parts = path.split("/").filter((part) => part !== "");
  const name = parts.at(-1) ?? path;
  const folder = parts.at(-2);
  return folder === undefined ? name : `${name} in ${folder}`;
}

export function GhLocationRow({
  label,
  description,
}: {
  label: string;
  description: string;
}): ReactElement {
  const chosen = useGitHubStore((state) => state.status?.chosenGh ?? null);
  const chooseGh = useGitHubStore((state) => state.chooseGh);
  const resetGh = useGitHubStore((state) => state.resetGh);
  const [refused, setRefused] = useState<GhChoiceRefusal | null>(null);
  const [busy, setBusy] = useState(false);

  const signedIn = (): void => {
    void usePullRequestFactsStore.getState().refreshFailed();
    void useReviewStore.getState().recheckWithToken(null);
  };
  const choose = (): void => {
    setBusy(true);
    void chooseGh().then((answer) => {
      setBusy(false);
      setRefused(answer.refused);
      if (answer.nowReady) {
        signedIn();
      }
    });
  };
  const reset = (): void => {
    setRefused(null);
    setBusy(true);
    void resetGh().then((nowReady) => {
      setBusy(false);
      if (nowReady) {
        signedIn();
      }
    });
  };

  return (
    <div className="flex items-start justify-between gap-6 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-base font-medium text-foreground">{label}</span>
          {chosen !== null && (
            <Button
              variant="ghost"
              size="sm"
              className="h-5 px-1.5 text-sm text-text-muted"
              aria-label={`Reset ${label} to its default`}
              disabled={busy}
              onClick={reset}
            >
              Reset
            </Button>
          )}
        </div>
        <p className="mt-0.5 max-w-prose text-sm leading-snug text-text-muted">{description}</p>
        {refused !== null && (
          <p role="status" className="mt-1 text-sm leading-snug text-foreground">
            {refusalSentence(refused)}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-3 self-center">
        <span
          id="gh-location-value"
          className="max-w-40 truncate text-sm text-text-muted"
          title={chosen ?? undefined}
        >
          {chosen === null ? "Found for you" : shortName(chosen)}
        </span>
        <Button variant="outline" size="sm" disabled={busy} onClick={choose}>
          Choose…
        </Button>
      </div>
    </div>
  );
}
