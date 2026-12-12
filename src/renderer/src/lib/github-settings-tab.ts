import type { GhStatus, GitHubStatus } from "../../../shared/github-posting";
import type { SettingEntry } from "./settings-catalog";

// What Settings ▸ GitHub draws in each state main reports, as data: which rows stand under the
// connection line, and whether the token block and the Advanced fold are open, folded or not
// there. The tab draws this and decides nothing, so every state has a test.
//
// **Each state draws what fixes it, and nothing it does not need.** The connection line and its
// one action come first, always (`lib/github-connection.ts`). Under it:
//
//   - The GitHub username row only while gh is not connected. With gh ready the inbox asks as the
//     reader and the username is unused; a row that said "not needed" of itself was drawn here
//     before, and a row that is not needed is not drawn. Hiding it is drawing, never a reset: a
//     username already typed stays in settings for the day gh is gone.
//   - The token block ("Use a token instead") open while gh is missing or off, where a token is
//     the way in. Folded where the connection line's action is the fix (signed out, too old, no
//     answer) or gh already works.
//   - `Use gh when it is installed` and `Where gh is` in one Advanced fold at the bottom, since
//     almost nobody turns gh off or picks the file. Open when gh is off, because the toggle is the
//     thing the reader changed. `Where gh is` stands outside the fold when gh is missing or too
//     old, where choosing the right file is the fix.
//   - A run main refuses GitHub for draws the connection line alone: nothing under it can change
//     that.
//
// **A search shows every row it matches, whatever the state.** A reader who types "username" or
// "gh" is looking for that row, and a row the state hides or a fold keeps shut would read as
// "there is no such setting". So while the dialog is filtered, the matched rows are drawn flat,
// in catalog order, with no fold.

/** Whether a block is drawn open, drawn folded (the reader can open it), or not drawn at all. */
export type Fold = "open" | "folded" | "hidden";

/** What the state asks the tab to draw, before any search. */
export type GitHubTabState = {
  /** The GitHub username row. */
  username: boolean;
  /** `Where gh is` under the connection line instead of in the Advanced fold. */
  ghLocationOutside: boolean;
  /** The token block, under "Use a token instead". */
  tokens: Fold;
  /** The fold that holds `Use gh when it is installed`, and `Where gh is` when it is not outside. */
  advanced: Fold;
};

const CONNECTED: GitHubTabState = {
  username: false,
  ghLocationOutside: false,
  tokens: "folded",
  advanced: "folded",
};

/** Signed out, sign-in stopped working, no answer: the connection line's command is the fix. */
const LINE_FIXES_IT: GitHubTabState = {
  username: true,
  ghLocationOutside: false,
  tokens: "folded",
  advanced: "folded",
};

function ghState(gh: GhStatus): GitHubTabState {
  switch (gh.kind) {
    case "ready":
      return CONNECTED;
    case "signedOut":
      return LINE_FIXES_IT;
    case "missing":
      return { username: true, ghLocationOutside: true, tokens: "open", advanced: "folded" };
    case "tooOld":
      return { username: true, ghLocationOutside: true, tokens: "folded", advanced: "folded" };
    case "off":
      return { username: true, ghLocationOutside: false, tokens: "open", advanced: "open" };
  }
}

/** The tab's state for what main reports. While main has not said (`null`, gh being found) it is
 * drawn as connected, the common answer, so that answer lands without rows appearing and
 * vanishing; any other answer adds its rows once. */
export function githubTabState(status: GitHubStatus | null): GitHubTabState {
  if (status === null) {
    return CONNECTED;
  }
  if (status.exposedBy.length > 0) {
    return { username: false, ghLocationOutside: false, tokens: "hidden", advanced: "hidden" };
  }
  return ghState(status.gh);
}

/** The tab, laid out: the rows under the connection line, the token block, and the Advanced fold
 * with its rows. */
export type GitHubTab = {
  rows: readonly SettingEntry[];
  tokens: Fold;
  advanced: Fold;
  advancedRows: readonly SettingEntry[];
};

/** Where one of the tab's rows goes in `state`: under the connection line, in the fold, or not
 * drawn. A row the tab does not know stays under the line, where every other tab draws its rows. */
function placeOf(entry: SettingEntry, state: GitHubTabState): "line" | "advanced" | "none" {
  switch (entry.key) {
    case "githubUsername":
      return state.username ? "line" : "none";
    case "useGh":
      return "advanced";
    case "ghLocation":
      return state.ghLocationOutside ? "line" : "advanced";
    default:
      return "line";
  }
}

/** Settings ▸ GitHub's `entries` (what the search left of the tab) laid out for `status`. */
export function githubTab(
  entries: readonly SettingEntry[],
  status: GitHubStatus | null,
  searching: boolean,
): GitHubTab {
  const state = githubTabState(status);
  if (searching) {
    return { rows: entries, tokens: state.tokens, advanced: "hidden", advancedRows: [] };
  }
  const advancedRows = entries.filter((entry) => placeOf(entry, state) === "advanced");
  return {
    rows: entries.filter((entry) => placeOf(entry, state) === "line"),
    tokens: state.tokens,
    advanced: state.advanced === "hidden" || advancedRows.length === 0 ? "hidden" : state.advanced,
    advancedRows: state.advanced === "hidden" ? [] : advancedRows,
  };
}

/** What `Where gh is` says beside its Choose… button: the chosen file, by the end of its path
 * (`tail`, drawn in the code font), or a word for where things stand without one. It says only
 * what is true of the state main reports: "Found for you" only for a gh main found on its own, and
 * "Not found" when it found none, where the row used to say "Found for you" too. */
export type GhLocationValue =
  /** The reader chose `tail`'s file and main runs it. */
  | { kind: "runs"; tail: string }
  /** The reader chose `tail`'s file, and Use gh is off, so nothing runs it. */
  | { kind: "chosen"; tail: string }
  /** Main found a gh on its own, through the login shell or the usual install paths. */
  | { kind: "found" }
  /** No gh anywhere main looks, chosen or not. */
  | { kind: "notFound" }
  /** Use gh is off and nothing was chosen: main does not look. */
  | { kind: "notUsed" }
  /** Main has not answered yet. */
  | { kind: "unknown" };

/** `…/bin/gh` for `/opt/homebrew/bin/gh`, and `/gh` for `/gh`: the folder and the file, which is
 * what tells two installs apart. */
export function ghPathTail(path: string): string {
  const parts = path.split("/").filter((part) => part !== "");
  return parts.length <= 2 ? `/${parts.join("/")}` : `…/${parts.slice(-2).join("/")}`;
}

/** `Where gh is`'s value for what main reports. */
export function ghLocationValue(status: GitHubStatus | null): GhLocationValue {
  if (status === null) {
    return { kind: "unknown" };
  }
  const chosen = status.chosenGh ?? null;
  switch (status.gh.kind) {
    case "off":
      return chosen === null ? { kind: "notUsed" } : { kind: "chosen", tail: ghPathTail(chosen) };
    case "missing":
      return { kind: "notFound" };
    case "tooOld":
    case "signedOut":
    case "ready":
      return chosen === null ? { kind: "found" } : { kind: "runs", tail: ghPathTail(chosen) };
  }
}
