import type { CommitSha } from "./git";
import type { GitHubFailure } from "./github-ipc";
import { fenced, oneLine } from "./history-text";
import { codeSpan } from "./postable-comment";

export type ConversationAuthor = { login: string | null; bot: boolean; reader: boolean };

export type CutText = { text: string; cut: boolean };

export type ConversationComment = {
  author: ConversationAuthor;
  at: string | null;
  url: string | null;
  commit: CommitSha | null;
  body: CutText;
};

export type ConversationThread = {
  path: string;
  line: number | null;
  originalLine: number | null;
  resolved: boolean;
  outdated: boolean;
  comments: readonly ConversationComment[];
  unread: number;
};

export type ConversationReviewState = "approved" | "changesRequested" | "commented" | "dismissed";

export type ConversationReview = {
  author: ConversationAuthor;
  state: ConversationReviewState;
  at: string | null;
  commit: CommitSha | null;
  body: CutText;
};

export type PullRequestConversation = {
  title: string | null;
  author: ConversationAuthor | null;
  head: CommitSha | null;
  threads: readonly ConversationThread[];
  threadsUnread: number;
  reviews: readonly ConversationReview[];
  reviewsUnread: number;
};

export type ConversationRead =
  | { kind: "read"; conversation: PullRequestConversation }
  | { kind: "unavailable"; failure: GitHubFailure };

export type ThreadLinks = {
  threadOfUrl: ReadonlyMap<string, number>;
  findingOfThread: ReadonlyMap<number, string>;
};

export function conversationSection(read: ConversationRead, links: ThreadLinks): string[] {
  if (read.kind === "unavailable") {
    return [`GitHub could not be asked for the conversation: ${unavailableWords(read.failure)}`];
  }
  const { conversation } = read;
  return [
    "### Review threads",
    ...threadsBlocks(conversation, links),
    "### Reviews submitted on GitHub",
    ...reviewsBlocks(conversation),
  ];
}

function threadsBlocks(conversation: PullRequestConversation, links: ThreadLinks): string[] {
  const { threads, threadsUnread } = conversation;
  const cut =
    threadsUnread === 0
      ? []
      : [
          `GitHub has ${threads.length + threadsUnread} review threads; the ${threadsUnread} past the first ${threads.length} are not here.`,
        ];
  if (threads.length === 0 && threadsUnread === 0) {
    return ["There are no review threads on this pull request."];
  }
  return [...cut, ...threads.flatMap((thread, index) => threadBlocks(thread, index + 1, links))];
}

function threadBlocks(thread: ConversationThread, number: number, links: ThreadLinks): string[] {
  const facts = [
    `- Where: ${codeSpan(oneLine(thread.path))}${threadLineWords(thread)}`,
    `- Resolved: ${thread.resolved ? "yes" : "no"}`,
    `- Outdated: ${thread.outdated ? "yes, the lines it was written on have changed since" : "no"}`,
  ];
  const finding = links.findingOfThread.get(number);
  if (finding !== undefined) {
    facts.push(`- Opened by finding ${finding} above, posted from Reviewer.`);
  }
  if (thread.unread > 0) {
    facts.push(
      `- GitHub has ${thread.comments.length + thread.unread} comments in it; the ${thread.unread} past the first ${thread.comments.length} are not here.`,
    );
  }
  return [
    `#### Thread ${number}`,
    facts.join("\n"),
    ...thread.comments.flatMap((comment, index) => [
      `Comment ${index + 1}, by ${authorWords(comment.author)}${timeWords(comment.at)}${commitWords(comment.commit)}:`,
      ...quoted(comment.body),
    ]),
  ];
}

function threadLineWords(thread: ConversationThread): string {
  if (thread.line !== null) {
    return thread.originalLine === null || thread.originalLine === thread.line
      ? ` line ${thread.line}`
      : ` line ${thread.line} now (line ${thread.originalLine} when it was written)`;
  }
  return thread.originalLine === null
    ? ""
    : ` (line ${thread.originalLine} when it was written; the diff no longer has that line)`;
}

function reviewsBlocks(conversation: PullRequestConversation): string[] {
  const { reviews, reviewsUnread } = conversation;
  const cut =
    reviewsUnread === 0 ? [] : [`GitHub has ${reviewsUnread} more reviews that are not here.`];
  if (reviews.length === 0) {
    return [...cut, "No review has been submitted on this pull request."];
  }
  return [
    ...cut,
    ...reviews.flatMap((review, index) => [
      `#### GitHub review ${index + 1}`,
      [
        `- By: ${authorWords(review.author)}`,
        `- State: ${reviewStateWords(review.state)}`,
        `- Submitted: ${review.at ?? "not known"}`,
        `- On commit: ${review.commit ?? "not known"}`,
      ].join("\n"),
      ...(review.body.text.trim() === "" ? ["It has no text."] : quoted(review.body)),
    ]),
  ];
}

function reviewStateWords(state: ConversationReviewState): string {
  switch (state) {
    case "approved":
      return "approved";
    case "changesRequested":
      return "changes requested";
    case "commented":
      return "commented";
    case "dismissed":
      return "dismissed";
  }
}

export function authorWords(author: ConversationAuthor): string {
  const name = author.login === null ? "a deleted account" : `@${oneLine(author.login)}`;
  const notes = [author.reader ? "the reader" : null, author.bot ? "a bot" : null].filter(
    (note) => note !== null,
  );
  return notes.length === 0 ? name : `${name} (${notes.join(", ")})`;
}

function timeWords(at: string | null): string {
  return at === null ? "" : `, ${oneLine(at)}`;
}

function commitWords(commit: CommitSha | null): string {
  return commit === null ? "" : `, on commit ${commit}`;
}

function unavailableWords(failure: GitHubFailure): string {
  switch (failure.code) {
    case "noToken":
      return "Reviewer is not signed in to GitHub for this pull request, and GitHub answers this question only to a signed-in account.";
    case "network":
      return "the network did not reach GitHub.";
    case "timeout":
      return "GitHub did not answer in time.";
    case "rateLimited":
      return `GitHub's rate limit for this sign-in is spent until ${new Date(failure.resetAt).toISOString()}.`;
    case "unauthorized":
      return "GitHub refused the sign-in.";
    case "forbidden":
      return "GitHub refused this sign-in access to the pull request.";
    case "notFound":
      return "GitHub has no such pull request, or does not show it to this sign-in.";
    case "unprocessable":
      return "GitHub refused the question.";
    case "tooLarge":
      return "GitHub's answer was larger than Reviewer reads.";
    case "unavailable":
      return `GitHub answered with an error (HTTP ${failure.status}).`;
    case "badResponse":
      return "GitHub's answer could not be read.";
    case "unexpected":
      return "something went wrong in Reviewer while asking.";
  }
}

function quoted(body: CutText): string[] {
  return body.cut
    ? [fenced(body.text), "The text is longer than Reviewer reads; the rest is not here."]
    : [fenced(body.text)];
}
