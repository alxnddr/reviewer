import type { RootContent } from "mdast";
import type { CommitSha } from "../../../shared/git";
import {
  PULL_REQUEST_BODY_MAX,
  type GitHubActivityFailure,
  type GitHubChecks,
  type GitHubClosingIssue,
  type GitHubPullRequestActivity,
  type GitHubRequestedReviewer,
  type GitHubReview,
  type GitHubReviewThread,
  type ThreadLines,
} from "../../../shared/github-ipc";
import type { GitHubStatus } from "../../../shared/github-posting";
import { parseMarkdown } from "../../../shared/markdown";
import { countLabel } from "../../../shared/plural";
import type { PullRequest } from "../../../shared/pull-request";
import type { Comment, ReviewSide } from "../../../shared/review";
import type { Loadable } from "../stores/pull-request-facts";
import { githubChecksPageUrl } from "./github-links";

// What the overview of a pull request review says about what is happening on it, in the last
// lines of the identity block (`components/PullRequestActivity.tsx`): the checks, who reviewed it and how, the
// open conversations — and which of them sit where this review also comments — the issues it
// closes, and the author's own description. Every sentence is decided here, so each has a test
// and the component only lays the lines out.
//
// **Quiet by construction.** A part GitHub did not answer about is drawn as nothing — no error,
// no "couldn't load": the reader came for the agent's review, and these lines are context. A
// reader with no sign-in sees none of it, and nothing that asks them to sign in: Settings ▸ GitHub
// already says what a sign-in adds, and the identity block's line says it when a pull request is
// hidden (`lib/pull-request-facts.ts`).
//
// **Read, never act.** Nothing here offers to resolve a thread, re-run a check, request a
// reviewer or submit: each is a write the app does not make (`main/github/never-submit.test.ts`).
// The links go to GitHub, where the reader acts with their own hand.

/** How many names a line spells before it says how many more. */
const NAMES_SHOWN = 3;

/** What the activity lines draw: nothing (no sign-in, or GitHub gave no answer), the rows held
 * open while the answer is on its way — so the agent's title below does not jump when it lands —
 * or the answer. */
export type ActivityView =
  | { kind: "nothing" }
  | { kind: "waiting" }
  | { kind: "shown"; activity: GitHubPullRequestActivity };

export function activityView(
  activity: Loadable<GitHubPullRequestActivity, GitHubActivityFailure> | null,
  canAsk: boolean,
): ActivityView {
  if (!canAsk) {
    return { kind: "nothing" };
  }
  if (activity === null) {
    return { kind: "waiting" };
  }
  switch (activity.phase) {
    case "idle":
    case "loading":
      return { kind: "waiting" };
    case "loaded":
      return { kind: "shown", activity: activity.value };
    case "failed":
      return { kind: "nothing" };
  }
}

/** The rows `waiting` holds open: the checks line and the reviews line, the two drawn whenever
 * GitHub answers, and — while GitHub's account of the pull request, which carries its
 * description, is itself still on its way — the description fold's, which most pull requests
 * have. Once the description is known, the fold is drawn as it is rather than held for: it comes
 * from that account, not from the activity. The conversations, the overlap note and the issues
 * appear only when they have something to say, and cannot be known before the answer, so a
 * pull request with them still moves the title by those lines. */
export function waitingRows(descriptionKnown: boolean): number {
  return descriptionKnown ? 2 : 3;
}

/** The reader's own login as GitHub knows it when main asks about `owner`'s repository, in
 * main's order (`lib/github-connection.ts`'s `readerFor`): the token pasted for that owner, the
 * reader's `gh`, a classic token. Null when nobody is signed in. */
export function readerLogin(status: GitHubStatus | null, owner: string): string | null {
  if (status === null) {
    return null;
  }
  const folded = owner.toLowerCase();
  const ownerToken = status.tokens.find((token) => token.owner?.toLowerCase() === folded);
  if (ownerToken !== undefined) {
    return ownerToken.login;
  }
  if (status.gh.kind === "ready") {
    return status.gh.login;
  }
  return status.tokens.find((token) => token.owner === null)?.login ?? null;
}

/** `a`, `a and b`, `a, b and c`, `a, b, c and 4 more`. */
export function nameList(names: readonly string[]): string {
  const shown = names.slice(0, NAMES_SHOWN);
  const more = names.length - shown.length;
  if (more > 0) {
    return `${shown.join(", ")} and ${more} more`;
  }
  if (shown.length <= 1) {
    return shown[0] ?? "";
  }
  return `${shown.slice(0, -1).join(", ")} and ${shown.at(-1) ?? ""}`;
}

// --- checks ---------------------------------------------------------------------------------

/** A failing check named on the line, with where it opens: its page on github.com, else the pull
 * request's Checks tab. */
export type FailingCheck = { name: string; url: string };

/** The checks line. `summary` is the rollup in words and counts, drawn in `tone`'s ink;
 * `failing` names the first few failing checks and `moreFailing` counts the rest; `newer` says
 * the checks are for a newer commit than the one the review read. */
export type ChecksLine = {
  tone: GitHubChecks["state"];
  summary: string;
  failing: readonly FailingCheck[];
  moreFailing: number;
  newer: boolean;
};

/** What the checks line says. `head` is the commit GitHub has as the pull request's head — the
 * one the checks ran on — and `reviewedHead` the one the review read, when it says. */
export function checksLine(
  checks: GitHubChecks,
  pr: PullRequest,
  head: CommitSha | null,
  reviewedHead: CommitSha | null,
): ChecksLine {
  const { passing, failing, running, skipped } = checks.counts;
  const total = passing + failing + running + skipped;
  const named = checks.checks
    .filter((check) => check.outcome === "failing")
    .slice(0, NAMES_SHOWN)
    .map((check) => ({ name: check.name, url: check.url ?? githubChecksPageUrl(pr) }));
  return {
    tone: checks.state,
    summary: checksSummary(checks.state, checks.counts, total),
    failing: checks.state === "failing" ? named : [],
    moreFailing: checks.state === "failing" ? Math.max(0, failing - named.length) : 0,
    newer: head !== null && reviewedHead !== null && head !== reviewedHead,
  };
}

function checksSummary(
  state: GitHubChecks["state"],
  counts: GitHubChecks["counts"],
  total: number,
): string {
  switch (state) {
    case "none":
      return "No checks";
    case "passing":
      // GitHub rolls a run where every check was skipped up as passing: say what happened, not
      // "0 checks passing".
      if (counts.passing === 0) {
        return counts.skipped > 0
          ? `${countLabel(counts.skipped, "check")} skipped`
          : "Checks passing";
      }
      return counts.skipped > 0
        ? `${countLabel(counts.passing, "check")} passing, ${counts.skipped} skipped`
        : `${countLabel(counts.passing, "check")} passing`;
    case "failing":
      if (counts.failing === 0) {
        return "Checks failing";
      }
      return counts.failing === total
        ? `${countLabel(counts.failing, "check")} failing`
        : `${counts.failing} of ${total} checks failing`;
    case "running":
      return `Checks running, ${total - counts.running} of ${total} done`;
  }
}

// --- reviewers ------------------------------------------------------------------------------

/** A reviewer as a line names them: `you`, their login, `ghost` for a deleted account (GitHub's
 * own word for it), an app with `(bot)` after its login. */
function reviewerName(review: GitHubReview, me: string | null): string {
  if (review.login === null) {
    return "ghost";
  }
  if (me !== null && review.login.toLowerCase() === me.toLowerCase()) {
    return "you";
  }
  return review.bot ? `${review.login} (bot)` : review.login;
}

function requestedName(reviewer: GitHubRequestedReviewer, me: string | null): string {
  switch (reviewer.kind) {
    case "user":
      return me !== null && reviewer.name.toLowerCase() === me.toLowerCase()
        ? "you"
        : reviewer.name;
    case "bot":
      return `${reviewer.name} (bot)`;
    case "team":
      return `${reviewer.name} (team)`;
  }
}

/** Who reviewed the pull request and how, and who is still asked:
 * `Changes requested by kim · Approved by lee · Comments from coderabbitai (bot) · Waiting on you`.
 * A request for changes leads: it is the one a reader must not miss, and an approval beside it
 * does not clear it. `No reviews yet` leads when nobody has reviewed. Null when GitHub said
 * neither. */
export function reviewersLine(
  reviews: readonly GitHubReview[] | null,
  requested: readonly GitHubRequestedReviewer[] | null,
  me: string | null,
): string | null {
  if (reviews === null && requested === null) {
    return null;
  }
  const by = (state: GitHubReview["state"]): string[] =>
    (reviews ?? []).filter((review) => review.state === state).map((r) => reviewerName(r, me));
  const asked = (requested ?? []).map((reviewer) => requestedName(reviewer, me));
  const parts = [
    ...(reviews !== null && reviews.length === 0 ? ["No reviews yet"] : []),
    ...group("Changes requested by", by("changesRequested")),
    ...group("Approved by", by("approved")),
    ...group("Comments from", by("commented")),
    ...group("Waiting on", asked),
  ];
  return parts.length === 0 ? null : parts.join(" · ");
}

function group(lead: string, names: readonly string[]): string[] {
  return names.length === 0 ? [] : [`${lead} ${nameList(names)}`];
}

// --- conversations --------------------------------------------------------------------------

/** How many of the pull request's conversations are still open: `3 of 7 conversations
 * unresolved`, `All 7 conversations resolved`, or — when GitHub has more threads than it named —
 * `At least 3 of 250 conversations unresolved`. Null with no conversations, or none named. */
export function conversationsLine(
  threads: readonly GitHubReviewThread[] | null,
  threadCount: number | null,
): string | null {
  if (threads === null || threadCount === null || threadCount === 0) {
    return null;
  }
  const unresolved = threads.filter((thread) => !thread.resolved).length;
  const complete = threads.length >= threadCount;
  if (unresolved === 0) {
    if (!complete) {
      return `No unresolved conversation among the first ${threads.length} of ${threadCount}`;
    }
    return threadCount === 1
      ? "1 conversation, resolved"
      : `All ${threadCount} conversations resolved`;
  }
  const count = `${unresolved} of ${threadCount} ${threadCount === 1 ? "conversation" : "conversations"} unresolved`;
  return complete ? count : `At least ${count}`;
}

/** An open conversation on GitHub that sits where this review also comments: `label` is its
 * place in the app's reference spelling (`src/queue.ts:40-42`), `author` who started it, `url` its
 * first comment on github.com. */
export type OverlapThread = { label: string; author: string; url: string | null };

export type OverlapInput = {
  threads: readonly GitHubReviewThread[];
  comments: readonly Comment[];
  /** GitHub's head now, which a thread's `lines` are numbered against. */
  head: CommitSha | null;
  /** The commit the review read, which its comments are numbered against. */
  reviewedHead: CommitSha | null;
  me: string | null;
};

/** The side of the diff a thread is on, in the review's words. */
function sideOf(thread: GitHubReviewThread): ReviewSide {
  switch (thread.side) {
    case "LEFT":
      return "deletions";
    case "RIGHT":
      return "additions";
  }
}

/** A thread's lines numbered against the reviewed commit, or null when that cannot be told: its
 * current lines when GitHub's head is the reviewed commit, else the lines it was written at when
 * it was written on the reviewed commit. Anything else would compare lines of two different
 * files' versions, so it is not compared at all. */
function linesAtReview(
  thread: GitHubReviewThread,
  head: CommitSha | null,
  reviewedHead: CommitSha,
): ThreadLines | null {
  if (head === reviewedHead && thread.lines !== null) {
    return thread.lines;
  }
  return thread.original?.commit === reviewedHead ? thread.original.lines : null;
}

/** The open, current threads on GitHub that cover a line one of this review's comments covers,
 * on the same file and side, in GitHub's order — so the reader does not post what is already being
 * discussed. Empty when the review does not say which commit it read: then no line can be
 * compared. */
export function overlappingThreads(input: OverlapInput): OverlapThread[] {
  const { reviewedHead } = input;
  if (reviewedHead === null) {
    return [];
  }
  return input.threads.flatMap((thread) => {
    if (thread.resolved || thread.outdated) {
      return [];
    }
    const lines = linesAtReview(thread, input.head, reviewedHead);
    const side = sideOf(thread);
    const overlaps =
      lines !== null &&
      input.comments.some(
        (comment) =>
          comment.file === thread.path &&
          comment.side === side &&
          comment.startLine <= lines.end &&
          lines.start <= comment.endLine,
      );
    if (!overlaps) {
      return [];
    }
    return [
      {
        label:
          lines.start === lines.end
            ? `${thread.path}:${lines.start}`
            : `${thread.path}:${lines.start}-${lines.end}`,
        author: threadAuthor(thread, input.me),
        url: thread.url,
      },
    ];
  });
}

function threadAuthor(thread: GitHubReviewThread, me: string | null): string {
  if (thread.author === null) {
    return "ghost";
  }
  if (me !== null && thread.author.toLowerCase() === me.toLowerCase()) {
    return "you";
  }
  return thread.bot ? `${thread.author} (bot)` : thread.author;
}

/** The lead of the overlap note, before the threads it names. */
export const OVERLAP_LEAD = "GitHub already has open conversations where this review comments:";

/** The first few of a list a line names, and how many it leaves unnamed. */
export type FirstFew<Item> = { shown: readonly Item[]; more: number };

/** The overlap note's threads, the first few of them, and how many more. */
export function overlapShown(threads: readonly OverlapThread[]): FirstFew<OverlapThread> {
  const shown = threads.slice(0, NAMES_SHOWN);
  return { shown, more: threads.length - shown.length };
}

// --- closes ---------------------------------------------------------------------------------

/** An issue the pull request closes, as the line links it: `#470` in the same repository,
 * `acme/handbook#12` in another, with its title for the tooltip. */
export type ClosingIssueLink = { label: string; title: string; url: string };

export function closingIssues(closes: readonly GitHubClosingIssue[]): ClosingIssueLink[] {
  return closes.map((issue) => ({
    label:
      issue.repository === null
        ? `#${issue.number}`
        : `${issue.repository.owner}/${issue.repository.repo}#${issue.number}`,
    title: issue.title,
    url: issue.url,
  }));
}

// --- the description ------------------------------------------------------------------------

/** Where a piece of the source text starts and ends, as offsets. */
type TextSpan = { start: number; end: number };

/** The description as the fold renders it: its HTML comments dropped — a pull request template
 * is full of them, and the app renders no HTML, so they would show as their own source — and
 * trimmed. Only comment nodes the markdown parser found are cut, so a `<!--` inside a code span or
 * a fence stays, being code. Empty when nothing else is left. */
export function descriptionMarkdown(body: string): string {
  const cuts: TextSpan[] = [];
  const visit = (node: RootContent): void => {
    if (node.type === "html") {
      const value = node.value.trim();
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (
        value.startsWith("<!--") &&
        value.endsWith("-->") &&
        start !== undefined &&
        end !== undefined
      ) {
        cuts.push({ start, end });
      }
      return;
    }
    if ("children" in node) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };
  for (const child of parseMarkdown(body).children) {
    visit(child);
  }
  let text = body;
  for (const cut of cuts.toSorted((a, b) => b.start - a.start)) {
    text = text.slice(0, cut.start) + text.slice(cut.end);
  }
  return text.trim();
}

/** Whether main cut the description at the wire's bound (`PULL_REQUEST_BODY_MAX`), so the rest
 * is only on GitHub. */
export function descriptionCutShort(body: string): boolean {
  return body.length >= PULL_REQUEST_BODY_MAX;
}

/** The fold's label: whose description it is, when GitHub said. */
export function descriptionLabel(author: string | null): string {
  return author === null ? "Description" : `Description from ${author}`;
}
