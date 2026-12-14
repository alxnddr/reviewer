import {
  exposureKind,
  GH_MIN_VERSION,
  ghVersionLabel,
  type ExposingSwitch,
  type ExposureKind,
  type GitHubPostFailure,
  type GitHubStatus,
} from "../../../shared/github-posting";
import type { PullRequest } from "../../../shared/pull-request";
import { assertNever } from "../../../shared/assert";
import { GH_INSTALL, GH_SIGN_IN, GH_UPGRADE } from "./gh-commands";
import { GITHUB_SETTINGS_PLACE } from "./github-failure-message";
import { canPost, credentialFailure } from "./github-posting";

// How Reviewer reaches GitHub, said to the reader: what Settings ▸ GitHub's Account section draws
// for each state main reports (`GitHubStatus`), and the smaller questions other surfaces ask of the
// same status. Pure, so every state's words have a test and no surface spells a state its own way.
//
// **Three states a reader meets, and one they do not choose.** gh not installed (or too old, which
// is the same first step, "Update gh"), installed and not signed in, or connected as a login; and
// a run main refuses gh for (`main/github/exposure.ts`), which says why and offers nothing. A
// state that is not connected draws the two steps, the passed one ticked, each with the command to
// copy and type in Terminal (`lib/gh-commands.ts`): the window only ever shows a command, never
// runs one. Main detects gh again whenever the window comes to the front while it is not
// connected, so there is no Check again: the reader comes back from Terminal and the step is
// ticked. The one version named is the one a too-old gh must reach (`GH_MIN_VERSION`).

/** One of the two connect steps. `command` is what to type, absent once the step is done. */
export type ConnectStep = { label: string; done: boolean; command: string | null };

/** What the Account section draws: nothing yet, the login, the two steps, or why gh is off. */
export type AccountView =
  | { kind: "detecting" }
  | { kind: "connected"; login: string }
  | { kind: "steps"; install: ConnectStep; signIn: ConnectStep; note: string | null }
  | { kind: "exposed"; sentence: string };

/** Who an ask of GitHub is made as: the reader's gh, signed in as `login`, or nobody. */
export type GitHubReader = { kind: "gh"; login: string } | { kind: "nobody" };

const SIGN_IN_STEP: ConnectStep = { label: "Sign in to GitHub", done: false, command: GH_SIGN_IN };

export function accountView(status: GitHubStatus | null): AccountView {
  if (status === null) {
    return { kind: "detecting" };
  }
  switch (status.kind) {
    case "connected":
      return { kind: "connected", login: status.login };
    case "notInstalled":
      return {
        kind: "steps",
        install: { label: "Install gh", done: false, command: GH_INSTALL },
        signIn: SIGN_IN_STEP,
        note: null,
      };
    case "tooOld":
      return {
        kind: "steps",
        install: { label: "Update gh", done: false, command: GH_UPGRADE },
        signIn: SIGN_IN_STEP,
        note: `This gh is too old: Reviewer needs ${ghVersionLabel(GH_MIN_VERSION)} or newer.`,
      };
    case "signedOut":
      return {
        kind: "steps",
        install: { label: "Install gh", done: true, command: null },
        signIn: SIGN_IN_STEP,
        note: "gh is installed but not signed in.",
      };
    case "exposed":
      return {
        kind: "exposed",
        sentence: `${exposedSentences(status.by)} gh and posting are off. Quit Reviewer and open it again from the Dock or Finder.`,
      };
    default:
      return assertNever(status);
  }
}

/** Who main asks GitHub as, by the status the window last heard. */
export function readerFor(status: GitHubStatus | null): GitHubReader {
  return status?.kind === "connected" ? { kind: "gh", login: status.login } : { kind: "nobody" };
}

/** `a`, `a and b`, `a, b and c`. */
function joinNames(names: readonly string[]): string {
  if (names.length <= 1) {
    return names[0] ?? "";
  }
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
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
  if (status.kind === "exposed") {
    return "exposed";
  }
  return canPost(status, pr) ? null : "connect";
}

/** Whether the line saying why Post is missing adds anything beside `failure`, the last post's:
 * not when the failure is about the credential (`credentialFailure`), whose sentence already
 * says what to do about the connection. The ones that take Post away (gh not signed in, a sign-in
 * GitHub refused) each say what to type, and a second sentence pointing at Settings under it said
 * one thing twice, in two inks. `debuggingEnabled` already says this run cannot post. */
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
