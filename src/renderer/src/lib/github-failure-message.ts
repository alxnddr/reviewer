import { assertNever } from "../../../shared/assert";
import type { GitHubFailure, GitHubQueueFailure } from "../../../shared/github-ipc";
import type { GitHubPostFailure } from "../../../shared/github-posting";
import { GH_REFRESH, GH_SIGN_IN } from "./gh-commands";
import type { GitHubReader } from "./github-connection";
import type { StopTally } from "./github-posting";

export const GITHUB_SETTINGS_PLACE = "Settings ▸ GitHub";

export function settingsLinkParts(text: string): { before: string; after: string } | null {
  const at = text.indexOf(GITHUB_SETTINGS_PLACE);
  return at === -1
    ? null
    : { before: text.slice(0, at), after: text.slice(at + GITHUB_SETTINGS_PLACE.length) };
}

const SPENT_LIMIT = "GitHub's limit for requests made through gh is used up";

const NOT_SIGNED_IN = `gh is not signed in. Connect it in ${GITHUB_SETTINGS_PLACE}.`;

const GH_SSO_SENTENCE =
  "If an organization owns the repository, it may require gh's sign-in to be authorized for its single sign-on.";

export function resetTime(resetAt: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(
    new Date(resetAt),
  );
}

export function githubFailureMessage(failure: GitHubFailure): string {
  switch (failure.code) {
    case "noToken":
      return `Reviewer could not ask GitHub as you: ${NOT_SIGNED_IN}`;
    case "rateLimited":
      return `${SPENT_LIMIT}. It resets at ${resetTime(failure.resetAt)}.`;
    case "notFound":
      return "GitHub showed Reviewer nothing at that address. It may be private, renamed or deleted.";
    case "unauthorized":
      return `GitHub did not accept gh's sign-in. Run ${GH_SIGN_IN} in Terminal.`;
    case "forbidden":
      return `GitHub refused the request made through gh. Run ${GH_REFRESH} in Terminal. ${GH_SSO_SENTENCE}`;
    case "unprocessable":
      return "GitHub could not run that request as asked.";
    case "tooLarge":
      return "GitHub's answer was too large to read.";
    case "unavailable":
      return `GitHub is having trouble (it answered ${failure.status}). Try again in a little while.`;
    case "timeout":
      return "GitHub did not answer in time. Try again.";
    case "network":
      return "GitHub could not be reached. Check the network connection and try again.";
    case "badResponse":
      return "GitHub answered with something Reviewer does not understand.";
    case "unexpected":
      return "Asking GitHub failed unexpectedly. Try again; if it keeps failing, quit and reopen Reviewer.";
    default:
      return assertNever(failure);
  }
}

export function githubUncheckedReason(failure: GitHubFailure): string {
  switch (failure.code) {
    case "noToken":
      return "gh is not signed in";
    case "rateLimited":
      return `${SPENT_LIMIT} until ${resetTime(failure.resetAt)}`;
    case "notFound":
      return "GitHub did not show it to Reviewer; it may be private, renamed or deleted";
    case "unauthorized":
      return `GitHub did not accept gh's sign-in; ${GH_SIGN_IN} in Terminal signs it in again`;
    case "forbidden":
      return `GitHub refused the request made through gh; ${GH_REFRESH} in Terminal renews its sign-in, and an organization may require it authorized for single sign-on`;
    case "unprocessable":
    case "badResponse":
      return "GitHub's answer was not one Reviewer understands";
    case "tooLarge":
      return "GitHub's diff of it is too large";
    case "unavailable":
      return "GitHub is having trouble";
    case "timeout":
      return "GitHub did not answer in time";
    case "network":
      return "GitHub could not be reached";
    case "unexpected":
      return "asking GitHub failed unexpectedly";
    default:
      return assertNever(failure);
  }
}

export function queueFailureMessage(failure: GitHubQueueFailure): string {
  return githubFailureMessage(failure);
}

const DEBUGGING_SENTENCE =
  "Reviewer was started with debugging or network-logging switches, which would let another program read this window or its traffic. gh and posting are off until you quit Reviewer and open it normally.";

export function githubPostFailureMessage(failure: GitHubPostFailure, reader: GitHubReader): string {
  switch (failure.code) {
    case "noToken":
      return `Reviewer can't post to this pull request as you: ${NOT_SIGNED_IN}`;
    case "unauthorized":
      return ghSignInLost("gh's sign-in stopped working.");
    case "forbidden":
      return `GitHub refused the request made through gh. Run ${GH_REFRESH} in Terminal, then post again. ${GH_SSO_SENTENCE}`;
    case "notFound":
      return `GitHub has nothing there that ${reader.kind === "gh" ? reader.login : "gh's sign-in"} can see. gh's sign-in may not reach this repository, or the pull request was moved or deleted.`;
    case "headMoved":
      return "The pull request has moved past the commit this review read.";
    case "pendingReviewConflict":
      return "You already have a pending review on this pull request that Reviewer cannot add to (started at another commit). Submit or discard it on GitHub, then post again.";
    case "lineNotInDiff":
      return "GitHub's diff does not carry these lines, so GitHub would not take this as a line comment. Copy it and comment by hand instead.";
    case "notPullRequest":
      return "This review does not name a pull request and the commit it read, so there is nowhere to post it.";
    case "notPostable":
      return "This comment has no text for the author to post.";
    case "changedSinceShown":
      return "The text was still being saved. Nothing was posted; post again.";
    case "alreadySubmitted":
      return "This comment went out with a review you already submitted.";
    case "notPending":
      return "This comment is not a pending draft on GitHub any more.";
    case "noRecord":
      return "This review was opened before Reviewer kept a record of what it posts. Close the tab and open the review file again, then post.";
    case "recordUnreadable":
      return "Reviewer cannot read this review's record of what it posted (damaged, or written by a newer Reviewer), so it posts nothing rather than risk posting twice.";
    case "debuggingEnabled":
      return DEBUGGING_SENTENCE;
    case "pendingReviewFull":
      return "Your pending review on GitHub holds more comments than Reviewer reads back, so it cannot tell what is already there. Submit it or remove some on GitHub, then post again.";
    case "bodyTooLong":
      return "This comment is longer than GitHub takes (65,536 characters, evidence included). Shorten it, or turn off copying evidence in Settings.";
    case "submittedMeanwhile":
      return "Your pending review was submitted on GitHub while Reviewer was adding to it. The comment being added went out with it, and Reviewer stopped there.";
    case "ownPullRequest":
      return "GitHub does not let you approve or request changes on your own pull request. Submit it as a comment.";
    case "nothingToSubmit":
      return "There is nothing to submit yet. Write a summary, post a comment, or approve.";
    case "notAllPosted":
      return "Not every comment was posted, so your review was not submitted. The ones that went are drafts on GitHub.";
    case "timeout":
      return "GitHub did not answer in time. The comment may still have been posted; posting again will not post it twice.";
    case "network":
      return "GitHub could not be reached. If the comment got through, posting again will not post it twice.";
    case "unavailable":
      return `GitHub is having trouble (it answered ${failure.status}). Posting again will not post anything twice.`;
    case "rateLimited":
    case "unprocessable":
    case "tooLarge":
    case "badResponse":
    case "unexpected":
      return githubFailureMessage(failure);
    default:
      return assertNever(failure);
  }
}

function ghSignInLost(what: string): string {
  return `${what} Run ${GH_SIGN_IN} in Terminal.`;
}

export function postStoppedMessage(
  failure: GitHubPostFailure,
  tally: StopTally,
  reader: GitHubReader,
): string {
  const reason = githubPostFailureMessage(failure, reader);
  const { onGitHub, notPosted, neverTried } = tally;
  const others = notPosted + neverTried;
  if (onGitHub === 0) {
    if (failure.code === "unauthorized") {
      const outcome = others === 1 ? "the comment was not posted" : "nothing was posted";
      return ghSignInLost(`gh's sign-in stopped working, so ${outcome}.`);
    }
    return reason;
  }
  if (others === 0) {
    return reason;
  }
  const on = `${onGitHub} of ${onGitHub + others} comments ${onGitHub === 1 ? "is" : "are"} on GitHub.`;
  return `${on} ${theOthers(notPosted, neverTried)} ${reason}`;
}

function theOthers(notPosted: number, neverTried: number): string {
  if (neverTried === 0) {
    return notPosted === 1 ? "The other one is not." : `The other ${notPosted} are not.`;
  }
  if (notPosted === 0) {
    return neverTried === 1
      ? "The other one was never tried."
      : `The other ${neverTried} were never tried.`;
  }
  const not = `${notPosted} ${notPosted === 1 ? "is" : "are"} not`;
  return `${not}, and ${neverTried} ${neverTried === 1 ? "was" : "were"} never tried.`;
}
