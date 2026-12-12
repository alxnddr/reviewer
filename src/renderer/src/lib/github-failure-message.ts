import { assertNever } from "../../../shared/assert";
import type {
  GitHubFailure,
  GitHubInboxFailure,
  GitHubQueueFailure,
} from "../../../shared/github-ipc";
import type { GitHubPostFailure, GitHubTokenRefusal } from "../../../shared/github-posting";
import { GH_REFRESH, GH_SIGN_IN } from "./gh-commands";
import type { GitHubReader } from "./github-connection";
import type { StopTally } from "./github-posting";

// The sentences for what GitHub's API answered instead of a value, composed here from the codes
// main sends (`shared/github-ipc.ts`) — the rule every failure in the app follows
// (`lib/git-failure-message.ts`). Two registers, each a closed switch, so a code Layer C adds (an
// expired token, a line outside the diff) is a compile error in both until it is said:
//
//   - `githubFailureMessage`: a whole sentence, for a surface whose job was the answer — the
//     inbox. It says what happened and what the reader can do.
//   - `githubUncheckedReason`: a clause, for a surface where GitHub's answer was a refinement the
//     app does without — the base prefill, the drift tooltip. It says why, quietly, and never
//     reads as an error, because the local answer is still there.
//
// And two for Layer C, each its own closed switch over its own union, because the same code
// means something else once the reader's token asked: `notFound` with a token is a repository
// the token was not granted, not one hidden from a stranger.
//
//   - `githubPostFailureMessage`: why posting, or removing a draft, did not happen — and, for an
//     answer that never arrived, that posting again cannot make a second copy. Said the same on
//     a card, in a "not checked" line and in the rail, so it never claims what the post came to;
//     `postStoppedMessage` adds where the comments stand for the one line that knows, the
//     rail's and the sheet's.
//   - `tokenRefusalMessage`: why a pasted token was not accepted. Never quotes the token.
//
// **Said for whoever asked.** Every function that can name a credential takes the `GitHubReader`
// the call was made as (`lib/github-connection.ts`'s `readerFor`, which mirrors main's order), so
// a 401 or a 403 through the reader's `gh` is not described as a token problem with a token's
// fix. Through `gh` the sentence names gh's sign-in and the command that renews it, from
// `lib/gh-commands.ts` — `GH_SIGN_IN` for a sign-in GitHub no longer accepts, the same command
// Settings ▸ GitHub then gives for the state main finds gh in, and `GH_REFRESH` for a refusal,
// which is also how an organization's single sign-on gets authorized — and says SSO may be why
// without claiming it is. Through a pasted token, or nobody, the words are the token's, as they were. The command
// is one the reader types; the app never runs it.
//
// **Nothing here says a pull request does not exist.** An unauthenticated call sees a private
// repository as `notFound`, and so does a token that was not granted it, so that code always
// names both readings — and says nothing about a sign-in, since the ask may have used a token.

type RateLimited = Extract<GitHubFailure, { code: "rateLimited" }>;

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

/** Whose limit is spent, said so the reader knows what it is about: the limit for asking
 * without a sign-in, which GitHub counts per network address, or the signed-in one's — gh's,
 * when gh asked, else the reader's own token's. A closed switch on the scope — "without a
 * sign-in" would be false for a token. */
function spentLimit(failure: RateLimited, reader: GitHubReader): string {
  switch (failure.scope) {
    case "anonymous":
      return "GitHub's limit for requests without a sign-in is used up on this network";
    case "token":
      return reader.kind === "gh"
        ? "GitHub's limit for requests made through gh is used up"
        : "GitHub's limit for your token is used up";
  }
}

/** Said after a refusal through gh, of the one cause the reader cannot see from here. */
const GH_SSO_SENTENCE =
  "If an organization owns the repository, it may require gh's sign-in to be authorized for its single sign-on.";

/** A reset as the reader's wall-clock time, `14:32` — what they compare with a clock. */
export function resetTime(resetAt: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(
    new Date(resetAt),
  );
}

export function githubFailureMessage(failure: GitHubFailure, reader: GitHubReader): string {
  switch (failure.code) {
    case "rateLimited":
      return `${spentLimit(failure, reader)}. It resets at ${resetTime(failure.resetAt)}.`;
    case "notFound":
      return "GitHub showed Reviewer nothing at that address. It may be private, renamed or deleted.";
    case "unauthorized":
      return reader.kind === "gh"
        ? `GitHub did not accept gh's sign-in. Run ${GH_SIGN_IN} in Terminal, then Check again in ${GITHUB_SETTINGS_PLACE}.`
        : "GitHub refused the request as unauthorized.";
    case "forbidden":
      return reader.kind === "gh"
        ? `GitHub refused the request made through gh. Run ${GH_REFRESH} in Terminal. ${GH_SSO_SENTENCE}`
        : "GitHub refused the request.";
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
export function githubUncheckedReason(failure: GitHubFailure, reader: GitHubReader): string {
  switch (failure.code) {
    case "rateLimited":
      return `${spentLimit(failure, reader)} until ${resetTime(failure.resetAt)}`;
    case "notFound":
      return "GitHub did not show it to Reviewer; it may be private, renamed or deleted";
    case "unauthorized":
      return reader.kind === "gh"
        ? `GitHub did not accept gh's sign-in; ${GH_SIGN_IN} in Terminal signs it in again`
        : "GitHub refused the request";
    case "forbidden":
      return reader.kind === "gh"
        ? `GitHub refused the request made through gh; ${GH_REFRESH} in Terminal renews its sign-in, and an organization may require it authorized for single sign-on`
        : "GitHub refused the request";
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

/** Review Pull Request… inbox's sentence. The inbox is drawn only while the reader's `gh` is not
 * signed in (the start screen's queue is that list otherwise), so it is always asked without a
 * sign-in, by the username in Settings, `who`. Two codes mean something only here: a 422 is the
 * search naming a user GitHub does not have, and `noLogin` is main finding neither a signed-in
 * `gh` nor a username to ask about. Everything else is the general sentence for a call made as
 * nobody. `exposed` is a run main does not use gh on (`main/github/exposure.ts`): there `noLogin`
 * offers only the username, since connecting gh would change nothing until a normal launch, and
 * Settings says why. */
export function inboxFailureMessage(
  failure: GitHubInboxFailure,
  who: string,
  exposed: boolean,
): string {
  switch (failure.code) {
    case "noLogin":
      return exposed
        ? `Add your GitHub username in ${GITHUB_SETTINGS_PLACE} to list the public pull requests that request your review.`
        : `Connect gh, or add your GitHub username, in ${GITHUB_SETTINGS_PLACE} to list the pull requests that request your review.`;
    case "unprocessable":
      return `GitHub has no user named ${who}. Check the GitHub username in ${GITHUB_SETTINGS_PLACE}.`;
    case "rateLimited":
    case "notFound":
    case "unauthorized":
    case "forbidden":
    case "tooLarge":
    case "unavailable":
    case "timeout":
    case "network":
    case "badResponse":
    case "unexpected":
      return githubFailureMessage(failure, ANONYMOUS);
    default:
      return assertNever(failure);
  }
}

/** The one reader the inbox is asked as. */
const ANONYMOUS: GitHubReader = { kind: "anonymous" };

/** The start screen queue's sentence. The queue is asked only as the reader's `gh`, so `reader` is
 * always gh's, and `noToken` is main finding gh not signed in after the window last heard it was:
 * the window's status is behind, and Settings' Check again brings it up to date. Everything else is
 * the general sentence, which names gh's sign-in and its fix where that is the cause. */
export function queueFailureMessage(failure: GitHubQueueFailure, reader: GitHubReader): string {
  switch (failure.code) {
    case "noToken":
      return `Reviewer could not ask GitHub as you, because gh is not signed in. Check again in ${GITHUB_SETTINGS_PLACE}.`;
    case "rateLimited":
    case "notFound":
    case "unauthorized":
    case "forbidden":
    case "unprocessable":
    case "tooLarge":
    case "unavailable":
    case "timeout":
    case "network":
    case "badResponse":
    case "unexpected":
      return githubFailureMessage(failure, reader);
    default:
      return assertNever(failure);
  }
}

/** Said for `debuggingEnabled` wherever it comes up. */
const DEBUGGING_SENTENCE =
  "Reviewer was started with debugging or network-logging switches, which would let another program read this window or its traffic. gh, tokens and posting are off until you quit Reviewer and open it normally.";

/** Why posting comments — or removing a pending draft — did not happen, for the credential that
 * asked (`reader`). The base codes take the general sentence except where the credential changes
 * what they mean. */
export function githubPostFailureMessage(failure: GitHubPostFailure, reader: GitHubReader): string {
  switch (failure.code) {
    case "noToken":
      return `Reviewer can't post to this pull request as you. Connect gh, or add a token for its owner, in ${GITHUB_SETTINGS_PLACE}.`;
    case "tokenExpired":
      return `Your GitHub token has expired. Make a new one and paste it in ${GITHUB_SETTINGS_PLACE}.`;
    case "unauthorized":
      return reader.kind === "gh"
        ? ghSignInLost("gh's sign-in stopped working.")
        : `GitHub did not accept your token. It may have been revoked or expired. Paste a new one in ${GITHUB_SETTINGS_PLACE}.`;
    case "forbidden":
      return reader.kind === "gh"
        ? `GitHub refused the request made through gh. Run ${GH_REFRESH} in Terminal, then post again. ${GH_SSO_SENTENCE}`
        : "GitHub refused. Your token may not cover this repository with Pull requests: Read and write, or the organization has not approved it yet. For a public repository of an organization you don't belong to, use a classic token with only public_repo.";
    case "notFound":
      return reader.kind === "gh"
        ? `GitHub has nothing there that ${reader.login} can see. gh's sign-in may not reach this repository, or the pull request was moved or deleted.`
        : "GitHub has nothing there that your token can see. The token may not cover this repository, or the pull request was moved or deleted.";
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
      return githubFailureMessage(failure, reader);
    default:
      return assertNever(failure);
  }
}

/** The sentence for a post GitHub refused because gh's sign-in is gone, after `what` happened: the
 * state in the words Settings ▸ GitHub uses for it (`lib/github-connection.ts`), and the way out
 * the Settings line gives, from `lib/gh-commands.ts`. */
function ghSignInLost(what: string): string {
  return `${what} Run ${GH_SIGN_IN} in Terminal, then Check again in ${GITHUB_SETTINGS_PLACE}.`;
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
    if (failure.code === "unauthorized" && reader.kind === "gh") {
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

/** Why a pasted token was not accepted. Names the kind or the scopes it found, never the token. */
export function tokenRefusalMessage(failure: GitHubTokenRefusal): string {
  switch (failure.code) {
    case "malformed":
      return "That is not a GitHub token. Paste the whole token, with nothing around it.";
    case "unsupportedKind":
      return unsupportedTokenMessage(failure.kind);
    case "classicScopes":
      return failure.scopes.length === 0
        ? "This classic token has no scopes, so it cannot comment. Give it public_repo and nothing else."
        : `This classic token has ${failure.scopes.join(", ")}. Reviewer takes a classic token only when its one scope is public_repo; anything wider reaches more than posting comments needs.`;
    case "classicScopesUnknown":
      return "GitHub did not say what this classic token can do, so Reviewer cannot take it.";
    case "debuggingEnabled":
      return DEBUGGING_SENTENCE;
    case "unauthorized":
      return "GitHub did not accept this token. Check it was copied whole, and that it has not expired or been revoked.";
    case "rateLimited":
    case "notFound":
    case "forbidden":
    case "unprocessable":
    case "tooLarge":
    case "unavailable":
    case "timeout":
    case "network":
    case "badResponse":
    case "unexpected":
      return githubFailureMessage(failure, PASTED_TOKEN);
    default:
      return assertNever(failure);
  }
}

/** The one reader a token being checked is asked as: itself. */
const PASTED_TOKEN: GitHubReader = { kind: "token" };

function unsupportedTokenMessage(
  kind: Extract<GitHubTokenRefusal, { code: "unsupportedKind" }>["kind"],
): string {
  switch (kind) {
    case "oauth":
      return "This is an OAuth token (gho_), likely the gh CLI's own. You don't need to paste it: when gh is installed and signed in, Reviewer asks it to make GitHub requests for you. Its scopes cannot be narrowed, so Reviewer won't hold it. To use a token anyway, make a fine-grained one.";
    case "appUser":
    case "installation":
    case "refresh":
      return "This is a GitHub App token. Reviewer takes a fine-grained personal access token, or a classic one with only public_repo.";
    case "unknown":
      return "Reviewer does not recognise this kind of token. Make a fine-grained personal access token (it starts github_pat_).";
  }
}
