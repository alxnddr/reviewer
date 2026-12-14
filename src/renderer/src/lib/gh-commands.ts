// The commands the window tells the reader to type into Terminal for their `gh`, each spelled
// once, here, so Settings ▸ GitHub's steps (`lib/github-connection.ts`) and a sentence about what
// GitHub answered through gh (`lib/github-failure-message.ts`) cannot give two commands for one
// state. The app never runs any of them for the reader: `gh auth login` opens a browser and asks
// for scopes the reader should choose with their eyes open.
//
// **Why `gh auth login` for every sign-in that is gone.** It is what `gh` itself tells a reader
// whose token is invalid or missing, and it works whatever is left of the old sign-in. `gh auth
// refresh` is kept for a sign-in GitHub still accepts but refuses a request through (a 403), where
// it renews the scopes and is how an organization's single sign-on gets authorized.

/** Installs gh, for a reader with Homebrew; the step's link names the other ways. */
export const GH_INSTALL = "brew install gh";

/** Signs gh in to github.com, again or for the first time. */
export const GH_SIGN_IN = "gh auth login";

/** Renews a sign-in GitHub still accepts: its scopes, and an organization's single sign-on. */
export const GH_REFRESH = "gh auth refresh";

/** Updates a gh older than Reviewer needs, for a reader who installed it with Homebrew. */
export const GH_UPGRADE = "brew upgrade gh";

/** Moves gh to another of the reader's accounts. */
export const GH_SWITCH = "gh auth switch";
