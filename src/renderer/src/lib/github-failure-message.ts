import { assertNever } from "../../../shared/assert";
import type { GitHubFailure, GitHubQueueFailure } from "../../../shared/github-ipc";
import type { GitHubPostFailure } from "../../../shared/github-posting";
import { GH_REFRESH, GH_SIGN_IN } from "./gh-commands";
import type { GitHubReader } from "./github-connection";
import type { StopTally } from "./github-posting";

// The sentences for what GitHub's API answered instead of a value, composed here from the codes
// main sends (`shared/github-ipc.ts`) — the rule every failure in the app follows
// (`lib/git-failure-message.ts`). Each a closed switch, so a new code is a compile error until it
// is said:
//
//   - `githubFailureMessage`: a whole sentence, for a surface whose job was the answer. It says
//     what happened and what the reader can do.
//   - `githubUncheckedReason`: a clause, for a surface where GitHub's answer was a refinement the
//     app does without — the base prefill, the drift tooltip. It says why, quietly, and never
//     reads as an error, because the local answer is still there.
//   - `githubPostFailureMessage`: why posting, or removing a draft, did not happen — and, for an
//     answer that never arrived, that posting again cannot make a second copy. `postStoppedMessage`
//     adds where the comments stand for the one line that knows, the rail's and the sheet's.
//
// Every request goes through the reader's `gh`, so a 401 is gh's sign-in GitHub no longer accepts
// and a 403 a refusal of a sign-in it does: each names the command that renews it, from
// `lib/gh-commands.ts`, which the reader types; the app never runs it. `noToken` is main finding
// gh not signed in when the call was made. Main detects gh again whenever the window comes to the
// front while gh is not connected, so no sentence asks the reader to press anything after.
//
// **Nothing here says a pull request does not exist.** A repository gh's sign-in cannot reach is
// `notFound` too, so that code always names both readings.

/** Where the reader connects Reviewer to GitHub, as every sentence here names it. A surface that
 * can open Settings draws this phrase as a link to the GitHub tab (`settingsLinkParts`), so the
 * sentence and the link are one string and cannot drift apart. */
export const GITHUB_SETTINGS_PLACE = "Settings ▸ GitHub";

/** A sentence split around `GITHUB_SETTINGS_PLACE`, for a surface that draws the place as a link,
 * or null when the sentence does not name it. */
export function settingsLinkParts(text: string): { before: string; after: string } | null {
  const at = text.indexOf(GITHUB_SETTINGS_PLACE);
  return at === -1
    ? null
    : { before: text.slice(0, at), after: text.slice(at + GITHUB_SETTINGS_PLACE.length) };
}

const SPENT_LIMIT = "GitHub's limit for requests made through gh is used up";

const NOT_SIGNED_IN = `gh is not signed in. Connect it in ${GITHUB_SETTINGS_PLACE}.`;

/** Said after a refusal through gh, of the one cause the reader cannot see from here. */
const GH_SSO_SENTENCE =
  "If an organization owns the repository, it may require gh's sign-in to be authorized for its single sign-on.";

/** A reset as the reader's wall-clock time, `14:32` — what they compare with a clock. */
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

/** Why GitHub's answer is missing, as the tail of a quiet note: "…: <reason>". */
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

/** The start screen queue's sentence: the general one, kept as its own name for the queue. */
export function queueFailureMessage(failure: GitHubQueueFailure): string {
  return githubFailureMessage(failure);
}

/** Said for `debuggingEnabled` wherever it comes up. */
const DEBUGGING_SENTENCE =
  "Reviewer was started with debugging or network-logging switches, which would let another program read this window or its traffic. gh and posting are off until you quit Reviewer and open it normally.";

/** Why posting comments — or removing a pending draft — did not happen, said for `reader`, whom
 * the window last knew gh to be signed in as. */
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
    // Not "this comment": the sentence is also the reason on the cards the batch never reached,
    // after "The batch stopped before this comment".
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

/** The sentence for a post GitHub refused because gh's sign-in is gone, after `what` happened. */
function ghSignInLost(what: string): string {
  return `${what} Run ${GH_SIGN_IN} in Terminal.`;
}

/** The line that says why the last post stopped, on the rail's foot and over the sheet
 * (`lib/github-posting.ts`'s `stoppedLine`), because a reader who clicked Post wants first to know
 * where their comments stand. It says where they stand on GitHub now (`StopTally`), not what this
 * post did, so it stays true whoever put a comment there: one already pending before the post,
 * and one that went out with a review the reader submitted while the post was adding to it, are
 * on GitHub, and the sheet lists them under On GitHub.
 *
 * - None of them is on GitHub: the reason alone, as a failure before the post began says it. For
 *   a sign-in gh lost that is said outright, since the sign-in's own sentence leaves it open:
 *   "nothing was posted" for a batch, "the comment was not posted" for one comment's Post.
 * - All of them are: the reason alone, which then never claims one is missing.
 * - Some are: how many of how many, then the others, then the reason. "The other one" rather
 *   than "the last one", because a comment GitHub's diff refused earlier in the batch is one of
 *   the others too; and those the post never tried are named as never tried, which is what their
 *   cards and rows say. */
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

/** What became of the comments a stopped post's line does not count as on GitHub: `notPosted`
 * tried and not there, `neverTried` not reached. At least one of them is not zero. */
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
