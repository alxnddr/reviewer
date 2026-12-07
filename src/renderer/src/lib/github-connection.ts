import {
  exposureKind,
  GH_MIN_VERSION,
  ghVersionLabel,
  type ExposingSwitch,
  type ExposureKind,
  type GitHubPostFailure,
  type GitHubStatus,
  type GitHubTokenStatus,
} from "../../../shared/github-posting";
import type { PullRequest } from "../../../shared/pull-request";
import { ghCommandFor, ghDiagnosticFor } from "./gh-commands";
import { GITHUB_SETTINGS_PLACE } from "./github-failure-message";
import { canPost, credentialFailure, tokenCovers } from "./github-posting";

// How Reviewer reaches GitHub, said to the reader: the one sentence and the actions Settings ▸
// GitHub draws for each state main reports (`GitHubStatus`), and the smaller questions other
// surfaces ask of the same status — who a read of a pull request was asked as, whom the inbox
// lists. Pure, so every state's words have a test and no surface
// spells a state its own way.
//
// **One sentence, then what to do.** Each state says what Reviewer can see now and the one thing
// that changes it. A state whose way out is outside the app — install `gh`, sign it in, update it
// — also offers a quiet Check again after its primary action, so the reader who did it gets
// Reviewer to notice with one click instead of a relaunch: main keeps what it found until asked.
// Which command a state asks for is `lib/gh-commands.ts`'s, the one place that decides it, so this
// line and a refused post's sentence name the same one. The only command the window ever shows is
// one the reader types themselves — Reviewer never runs `gh auth login` for them: that flow opens
// a browser and asks for scopes the reader should choose with their eyes open. No sentence names a
// token prefix, a scope or a path: the reader acts on none of them here. The one version named is
// the one a gh that is too old must reach (`GH_MIN_VERSION`), because "too old" alone does not say
// whether the gh the reader updated to is new enough.
//
// **The order main asks in** (`main/github/connection.ts`'s `authFor`): a token pasted for the
// pull request's owner, then the reader's `gh`, then a classic token, then nobody. `readerFor`
// mirrors it, so a sentence about a withheld answer names whoever actually asked.

/** What a connection line offers. Copy puts `command` on the clipboard and nothing else. */
export type ConnectionAction =
  | { kind: "checkAgain" }
  | { kind: "copyCommand"; command: string }
  | { kind: "aboutGh" }
  | { kind: "useGh" }
  | { kind: "forgetToken"; owner: string | null };

/** Settings ▸ GitHub's status line: a sentence, and its actions in the order they are drawn. */
export type ConnectionLine = { sentence: string; actions: readonly ConnectionAction[] };

/** Where `About gh` goes: GitHub's own page for it, which says how to install it. */
export const GH_HOME_URL = "https://cli.github.com";

/** `acme`, `acme and northwind`, `acme, northwind and public repositories`. */
function joinNames(names: readonly string[]): string {
  if (names.length <= 1) {
    return names[0] ?? "";
  }
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/** What one token reaches, as a sentence names it. */
function tokenReach(token: Pick<GitHubTokenStatus, "owner">): string {
  return token.owner ?? "public repositories";
}

/** The sentence for reading through pasted tokens alone. */
function tokensSentence(tokens: readonly GitHubTokenStatus[]): string {
  const [only] = tokens;
  if (tokens.length === 1 && only !== undefined) {
    return `Signed in with a token as ${only.login}, for ${tokenReach(only)}.`;
  }
  return `Signed in with tokens for ${joinNames(tokens.map((token) => tokenReach(token)))}.`;
}

const CHECK_AGAIN: ConnectionAction = { kind: "checkAgain" };

/** A line for a state whose way out is `command` typed in Terminal (`lib/gh-commands.ts`), or
 * asking again when no command changes it. */
function commandLine(said: string, command: string | null): ConnectionLine {
  return command === null
    ? { sentence: said, actions: [CHECK_AGAIN] }
    : {
        sentence: `${said} Run ${command} in Terminal, then check again.`,
        actions: [{ kind: "copyCommand", command }, CHECK_AGAIN],
      };
}

/** The line for a `gh` that is installed and not signed in to github.com, by why. */
function signedOutLine(gh: Extract<GitHubStatus["gh"], { kind: "signedOut" }>): ConnectionLine {
  const command = ghCommandFor(gh);
  switch (gh.why) {
    case "none":
      return commandLine("gh is installed but not signed in to github.com.", command);
    case "error":
    case "refreshExpired":
      return commandLine("gh's sign-in to github.com has stopped working.", command);
    case "timeout":
      return noAnswerLine(command, ghDiagnosticFor(gh));
  }
}

/** The line for a sign-in check that got no answer in time. Asking again is the way out and
 * comes first; the command that shows what gh says for itself is for when it keeps happening. */
function noAnswerLine(command: string | null, diagnostic: string | null): ConnectionLine {
  const said = "gh didn't answer in time when Reviewer asked whether it is signed in.";
  if (command !== null || diagnostic === null) {
    return commandLine(said, command);
  }
  return {
    sentence: `${said} If it keeps happening, run ${diagnostic} in Terminal.`,
    actions: [CHECK_AGAIN, { kind: "copyCommand", command: diagnostic }],
  };
}

/** The line for a `gh` older than Reviewer needs. Its command is one way to update it among
 * several, so the sentence says "for example". */
function tooOldLine(command: string | null): ConnectionLine {
  const said = `This gh is too old for Reviewer, which needs ${ghVersionLabel(GH_MIN_VERSION)} or newer.`;
  return command === null
    ? commandLine(`${said} Update it, then check again.`, null)
    : {
        sentence: `${said} Update it, for example with ${command}, then check again.`,
        actions: [{ kind: "copyCommand", command }, CHECK_AGAIN],
      };
}

/** A switch as the reader typed it: an environment variable by its name, a command-line switch
 * with its two dashes. */
function switchName(name: string): string {
  return name.toUpperCase() === name ? name : `--${name}`;
}

/** What a kind of switch hands another program, as the clause after "which". Each reads after one
 * name or several, so a sentence naming two switches of one kind needs no second form. */
function exposureClause(kind: ExposureKind): string {
  switch (kind) {
    case "devtools":
      return "other programs can use to drive this window";
    case "inspector":
      return "other programs can use to run code inside Reviewer";
    case "networkLog":
      return "can write Reviewer's network requests to a log";
    case "trace":
      return "can record Reviewer's internals to a file";
    case "tlsKeys":
      return "can write the keys to Reviewer's encrypted connections to a file";
    case "tlsTrust":
      return "can make Reviewer trust a server that is not GitHub";
    case "redirect":
      return "can send Reviewer's network traffic somewhere else";
  }
}

/** Which switches the run was started with and what each kind of them exposes: one sentence per
 * kind, in the order main named them, each switch named as the reader typed it. A proxy switch
 * exposes the traffic and not the window, so one clause for every switch would be false for most
 * of them. */
function exposedSentences(names: readonly ExposingSwitch[]): string {
  const byKind = new Map<ExposureKind, string[]>();
  for (const name of names) {
    const kind = exposureKind(name);
    byKind.set(kind, [...(byKind.get(kind) ?? []), switchName(name)]);
  }
  return [...byKind]
    .map(([kind, named], index) => {
      const lead = index === 0 ? "Reviewer was started with" : "It was also started with";
      return `${lead} ${joinNames(named)}, which ${exposureClause(kind)}.`;
    })
    .join(" ");
}

/** Settings ▸ GitHub's line for `status`. A run main refuses posting for says that first, naming
 * the switches and what each kind exposes, and offers nothing, whatever else is true: no action
 * here can change it, only a normal launch. Main does not run gh on such a run either
 * (`main/github/exposure.ts`), so the sentence names gh beside posting: Check again or Use gh
 * would change nothing. */
export function connectionLine(status: GitHubStatus): ConnectionLine {
  if (status.exposedBy.length > 0) {
    return {
      sentence: `${exposedSentences(status.exposedBy)} gh, tokens and posting are off. Quit Reviewer and open it again from the Dock or Finder.`,
      actions: [],
    };
  }
  const { gh, tokens } = status;
  switch (gh.kind) {
    case "ready": {
      // gh answers for every owner a pasted token does not: a classic token is never asked then.
      const owners = tokens.flatMap((token) => (token.owner === null ? [] : [token.owner]));
      const used =
        owners.length === 0
          ? ""
          : ` Your ${owners.length === 1 ? "token is" : "tokens are"} used for ${joinNames(owners)}.`;
      return { sentence: `Connected through gh as ${gh.login}.${used}`, actions: [CHECK_AGAIN] };
    }
    case "signedOut":
      return signedOutLine(gh);
    case "tooOld":
      return tooOldLine(ghCommandFor(gh));
    case "off":
      return {
        sentence: `Not using gh. ${
          tokens.length === 0
            ? "Reading public pull requests without a sign-in."
            : tokensSentence(tokens)
        }`,
        actions: [{ kind: "useGh" }],
      };
    case "missing": {
      const [only] = tokens;
      if (only === undefined) {
        return {
          sentence:
            "Reading public pull requests without a sign-in. To see private ones and post drafts, install GitHub's gh and sign in, or add a token.",
          actions: [{ kind: "aboutGh" }, CHECK_AGAIN],
        };
      }
      return {
        sentence: tokensSentence(tokens),
        actions:
          tokens.length === 1
            ? [{ kind: "forgetToken", owner: only.owner }, CHECK_AGAIN]
            : [CHECK_AGAIN],
      };
    }
  }
}

/** Who a read about `owner`'s repository is asked as, in main's order. */
export type GitHubReader =
  | { kind: "token" }
  | { kind: "gh"; login: string }
  | { kind: "anonymous" };

export function readerFor(status: GitHubStatus | null, owner: string): GitHubReader {
  if (status === null) {
    return { kind: "anonymous" };
  }
  const folded = owner.toLowerCase();
  if (status.tokens.some((token) => token.owner?.toLowerCase() === folded)) {
    return { kind: "token" };
  }
  if (status.gh.kind === "ready") {
    return { kind: "gh", login: status.gh.login };
  }
  return tokenCovers(status, owner) ? { kind: "token" } : { kind: "anonymous" };
}

/** Who the inbox is asked as: the reader's `gh` while it is signed in, else nobody — main keeps
 * pasted tokens out of the inbox (`main/github/connection.ts`'s `inboxAsk`), so a token never
 * asked it whatever is held. */
export function inboxReader(status: GitHubStatus | null): GitHubReader {
  return status?.gh.kind === "ready"
    ? { kind: "gh", login: status.gh.login }
    : { kind: "anonymous" };
}

/** Whom the inbox lists (`inboxWho`): someone to ask about; nobody, and then the inbox is a line
 * saying how to name someone, never an empty list that would claim nothing is waiting; or not
 * known yet, while main is still finding the reader's `gh` with no username typed to fall back on
 * — when telling the reader to connect `gh` would be false for one whose `gh` is signed in. */
export type InboxAsk = { kind: "ask"; who: string } | { kind: "nobody" } | { kind: "detecting" };

/** `@me` while the reader's `gh` is signed in (main asks as them), else the username typed into
 * Settings, else nobody once main has said how it reaches GitHub. */
export function inboxWho(status: GitHubStatus | null, typedLogin: string | null): InboxAsk {
  if (status?.gh.kind === "ready") {
    return { kind: "ask", who: "@me" };
  }
  if (typedLogin !== null) {
    return { kind: "ask", who: typedLogin };
  }
  return status === null ? { kind: "detecting" } : { kind: "nobody" };
}

/** Why a pull request review with comments for its author offers no Post: there is no way to post
 * as the reader (`connect`), or this run is one main refuses posting for (`exposed`). Null while
 * Post is offered, while main has not said yet, or when there is nothing to post. */
export function postingBlocked(
  status: GitHubStatus | null,
  pr: PullRequest | null,
  anythingToPost: boolean,
): "connect" | "exposed" | null {
  if (status === null || pr === null || !anythingToPost) {
    return null;
  }
  if (status.exposedBy.length > 0) {
    return "exposed";
  }
  return canPost(status, pr) ? null : "connect";
}

/** Whether the line saying why Post is missing adds anything beside `failure`, the last post's:
 * not when the failure is about the credential (`credentialFailure`), whose sentence already
 * says what to do about the connection. The ones that take Post away (no token, an expired one,
 * a sign-in GitHub refused, after which main finds gh signed out) each end in "… in Settings ▸
 * GitHub", and a second sentence pointing at the same place under it said one thing twice, in
 * two inks. `debuggingEnabled` already says this run cannot post. */
export function blockedSaysMore(
  blocked: "connect" | "exposed",
  failure: GitHubPostFailure | null,
): boolean {
  switch (blocked) {
    case "connect":
      return failure === null || !credentialFailure(failure);
    case "exposed":
      return failure?.code !== "debuggingEnabled";
  }
}

/** The one quiet line under the Comments section that says why Post is missing. */
export function postingBlockedSentence(blocked: "connect" | "exposed"): string {
  switch (blocked) {
    case "connect":
      return `To post these to the pull request, connect gh in ${GITHUB_SETTINGS_PLACE}.`;
    case "exposed":
      return `Posting is off for this run of Reviewer. ${GITHUB_SETTINGS_PLACE} says why.`;
  }
}
