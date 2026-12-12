import type { GhStatus } from "../../../shared/github-posting";

// The commands the window tells the reader to type into Terminal for their `gh`, each decided
// once, here, so two surfaces describing one state cannot give two commands for it. Settings ▸
// GitHub's connection line (`lib/github-connection.ts`) takes the command for the state main
// reports, and a sentence about what GitHub answered through gh (`lib/github-failure-message.ts`)
// takes the command for that answer: a 401 is the sign-in GitHub no longer accepts, and main reads
// gh's sign-in again after one, so the state the reader then sees in Settings asks for the same
// command the refused post did (`gh-commands.test.ts` holds the two together).
//
// **Why `gh auth login` for every sign-in that is gone.** It is what `gh` itself tells a reader
// whose token is invalid or missing, and it works whatever is left of the old sign-in: a refresh
// token that has expired is spent, so a refresh cannot renew it and the reader signs in again.
// `gh auth refresh` is kept for a sign-in GitHub still accepts but refuses a request through (a
// 403), where it renews the scopes and is how an organization's single sign-on gets authorized;
// that is a refusal while Settings says gh is connected, never a state of its own. The app never
// runs any of these for the reader.
//
// **A command that leaves a state, and one that only looks.** `ghCommandFor` is the way out of a
// state. A sign-in check that got no answer in time has none: asking again is the way out, and
// usually works. When it keeps happening the reader needs to see what gh says for itself, so that
// state also names `gh auth status` (`ghDiagnosticFor`), which changes nothing. It is kept apart
// from the way out because the refused post's sentence names only ways out, and this one is not.

/** Signs gh in to github.com, again or for the first time. */
export const GH_SIGN_IN = "gh auth login";

/** Renews a sign-in GitHub still accepts: its scopes, and an organization's single sign-on. */
export const GH_REFRESH = "gh auth refresh";

/** Updates a gh older than Reviewer needs, for a reader who installed it with Homebrew. */
export const GH_UPGRADE = "brew upgrade gh";

/** Shows what gh says of its own sign-in. Changes nothing. Without `--show-token`, gh prints the
 * token masked. */
export const GH_SHOW_STATUS = "gh auth status";

/** The command the reader types to leave `gh`'s state, or null for a state no command changes:
 * gh connected, turned off or not installed (whose way out is a page, not a command), or not
 * answering in time (whose way out is to ask again). */
export function ghCommandFor(gh: GhStatus): string | null {
  switch (gh.kind) {
    case "signedOut":
      return signedOutCommand(gh.why);
    case "tooOld":
      return GH_UPGRADE;
    case "ready":
    case "off":
    case "missing":
      return null;
  }
}

function signedOutCommand(why: Extract<GhStatus, { kind: "signedOut" }>["why"]): string | null {
  switch (why) {
    case "none":
    case "error":
    case "refreshExpired":
      return GH_SIGN_IN;
    case "timeout":
      return null;
  }
}

/** The command that shows the reader what gh says when Reviewer could not find out: only a
 * sign-in check that got no answer in time. Null for every other state. */
export function ghDiagnosticFor(gh: GhStatus): string | null {
  switch (gh.kind) {
    case "signedOut":
      return gh.why === "timeout" ? GH_SHOW_STATUS : null;
    case "tooOld":
    case "ready":
    case "off":
    case "missing":
      return null;
  }
}
