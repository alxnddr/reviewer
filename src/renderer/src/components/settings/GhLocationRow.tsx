import { useState, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import type { GhChoiceRefusal } from "../../../../shared/github-posting";
import { chooseGitHubGh, resetGitHubGh } from "@/lib/github-recheck";
import { useGitHubStore } from "@/stores/github";

// Settings ▸ GitHub's "Where gh is": the one row that is not a setting. Main runs that file, so
// main alone keeps the choice, from an open dialog it shows itself (`main/github/gh/chosen-gh.ts`
// says why); this row asks for the dialog (`Choose…`) or for the choice to be forgotten
// (`Reset`), and draws what main's status says. It reads the GitHub store itself rather than
// taking props, as `GitHubConnection` does: the dialog draws it once and it names main's state,
// not the settings store's.
//
// **What it shows** is the end of the path, the folder and the file — "Runs …/bin/gh", the tail
// in the code font, so it reads as a path and not as words — with the whole path on hover only: a
// path is not something the reader acts on here, and a long one would push the button out of the
// row. Choose… and Reset go through `lib/github-recheck.ts`, so a choice that signs gh in as
// someone new is acted on the way Check again's is.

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

/** `…/bin/gh` for `/opt/homebrew/bin/gh`, and `/gh` for `/gh`. */
function pathTail(path: string): string {
  const parts = path.split("/").filter((part) => part !== "");
  return parts.length <= 2 ? `/${parts.join("/")}` : `…/${parts.slice(-2).join("/")}`;
}

export function GhLocationRow({
  label,
  description,
}: {
  label: string;
  description: string;
}): ReactElement {
  const chosen = useGitHubStore((state) => state.status?.chosenGh ?? null);
  const [refused, setRefused] = useState<GhChoiceRefusal | null>(null);
  const [busy, setBusy] = useState(false);

  const choose = (): void => {
    setBusy(true);
    void chooseGitHubGh().then((refusal) => {
      setBusy(false);
      setRefused(refusal);
    });
  };
  const reset = (): void => {
    setRefused(null);
    setBusy(true);
    void resetGitHubGh().then(() => {
      setBusy(false);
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
          {chosen === null ? (
            "Found for you"
          ) : (
            <>
              Runs <code className="font-mono">{pathTail(chosen)}</code>
            </>
          )}
        </span>
        <Button variant="outline" size="sm" disabled={busy} onClick={choose}>
          Choose…
        </Button>
      </div>
    </div>
  );
}
