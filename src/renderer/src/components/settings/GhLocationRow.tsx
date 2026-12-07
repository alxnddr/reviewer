import { useState, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import type { GhChoiceRefusal } from "../../../../shared/github-posting";
import { chooseGitHubGh, resetGitHubGh } from "@/lib/github-recheck";
import { ghLocationValue, type GhLocationValue } from "@/lib/github-settings-tab";
import { useGitHubStore } from "@/stores/github";

// Settings ▸ GitHub's "Where gh is": the one row that is not a setting. Main runs that file, so
// main alone keeps the choice, from an open dialog it shows itself (`main/github/gh/chosen-gh.ts`
// says why); this row asks for the dialog (`Choose…`) or for the choice to be forgotten
// (`Reset`), and draws what main's status says. It reads the GitHub store itself rather than
// taking props, as `GitHubConnection` does: the dialog draws it once and it names main's state,
// not the settings store's.
//
// **What it shows** is what is true of the state main reports (`lib/github-settings-tab.ts`'s
// `ghLocationValue`, one test per state): a chosen file by the end of its path, the folder and the
// file ("Runs …/bin/gh", the tail in the code font, so it reads as a path and not as words), with
// the whole path on hover only, since a path is not something the reader acts on here and a long
// one would push the button out of the row; "Found for you" for a gh main found on its own; "Not
// found" when there is none, where this row once said "Found for you" while nothing was found;
// "Not used" while Use gh is off. Choose… and Reset go through `lib/github-recheck.ts`, so a
// choice that signs gh in as someone new is acted on the way Check again's is.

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

/** The words beside Choose… (`ghLocationValue` decides which). */
function GhLocationWords({ value }: { value: GhLocationValue }): ReactElement | null {
  switch (value.kind) {
    case "runs":
      return (
        <>
          Runs <code className="font-mono">{value.tail}</code>
        </>
      );
    case "chosen":
      return <code className="font-mono">{value.tail}</code>;
    case "found":
      return <>Found for you</>;
    case "notFound":
      return <>Not found</>;
    case "notUsed":
      return <>Not used</>;
    case "unknown":
      return null;
  }
}

export function GhLocationRow({
  label,
  description,
}: {
  label: string;
  description: string;
}): ReactElement {
  const status = useGitHubStore((state) => state.status);
  const chosen = status?.chosenGh ?? null;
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
          <GhLocationWords value={ghLocationValue(status)} />
        </span>
        <Button variant="outline" size="sm" disabled={busy} onClick={choose}>
          Choose…
        </Button>
      </div>
    </div>
  );
}
