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

export type ConnectStep = { label: string; done: boolean; command: string | null };

export type AccountView =
  | { kind: "detecting" }
  | { kind: "connected"; login: string }
  | { kind: "steps"; install: ConnectStep; signIn: ConnectStep; note: string | null }
  | { kind: "exposed"; sentence: string };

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

export function readerFor(status: GitHubStatus | null): GitHubReader {
  return status?.kind === "connected" ? { kind: "gh", login: status.login } : { kind: "nobody" };
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) {
    return names[0] ?? "";
  }
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

function switchName(name: string): string {
  return name.toUpperCase() === name ? name : `--${name}`;
}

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

export function postingBlockedSentence(blocked: "connect" | "exposed"): string {
  switch (blocked) {
    case "connect":
      return `To post these to the pull request, connect gh in ${GITHUB_SETTINGS_PLACE}.`;
    case "exposed":
      return `Posting is off for this run of Reviewer. ${GITHUB_SETTINGS_PLACE} says why.`;
  }
}
