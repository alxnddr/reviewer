import type { RootContent } from "mdast";
import type { CommitSha } from "../../../shared/git";
import {
  PULL_REQUEST_BODY_MAX,
  type GitHubFailure,
  type GitHubChecks,
  type GitHubPullRequestActivity,
  type GitHubPullRequestInfo,
  type GitHubPullRequestStack,
  type GitHubRequestedReviewer,
  type GitHubReview,
  type GitHubReviewThread,
  type ThreadLines,
} from "../../../shared/github-ipc";
import { parseMarkdown } from "../../../shared/markdown";
import type { PullRequest } from "../../../shared/pull-request";
import { countLabel } from "../../../shared/plural";
import type { Comment, ReviewSide } from "../../../shared/review";
import type { Loadable } from "../stores/pull-request-facts";

// What the overview of a pull request review says about what is happening on it, in the status
// strip of the pull request block (`components/PullRequestActivity.tsx`): the checks, who reviewed
// it and how, and the open conversations, each one short item; then the author's own description,
// folded. Every string is decided here, so each has a test and the component only lays them out.
//
// **Short items, detail in the tooltip.** The strip answers three questions in one glance: is CI
// red, has anyone already objected, is something already being discussed. So an item says the
// answer (`2 of 4 checks failing`, `kim requested changes, lee approved`, `1 open conversation`)
// and its tooltip says the rest: which checks fail, who only commented, who is still asked. An
// item with nothing to answer is not drawn: no checks, no open conversation.
//
// **What the strip does not say, and why.** The issues the pull request closes were a line here
// and were cut: they do not tell the reader which pull request this is, whether to trust the
// review, or what to post, and GitHub's sidebar has them one click away. The note on open
// conversations that sit where this review comments left the overview too: it named a line the
// reader had not seen yet, so it belongs where the comment is posted from. `overlappingThreads`
// still decides it, for that place.
//
// **Quiet by construction.** A part GitHub did not answer about is drawn as nothing: no error,
// no "couldn't load". The reader came for the agent's review, and these lines are context. A
// reader with no sign-in sees none of it, and nothing that asks them to sign in: Settings ▸ GitHub
// already says what a sign-in adds, and the facts line says it when a pull request is hidden
// (`lib/pull-request-facts.ts`).
//
// **Read, never act.** Nothing here offers to resolve a thread, re-run a check, request a
// reviewer or submit: each is a write the app does not make (`main/github/never-submit.test.ts`).
// The links go to GitHub, where the reader acts with their own hand.

/** How many names a list spells before it says how many more. */
const NAMES_SHOWN = 3;

/** What the status strip draws: nothing (no sign-in, or GitHub gave no answer), its row held open
 * while the answer is on its way, so the agent's title below does not jump when it lands, or the
 * answer. */
export type ActivityView =
  | { kind: "nothing" }
  | { kind: "waiting" }
  | { kind: "shown"; activity: GitHubPullRequestActivity };

export function activityView(
  activity: Loadable<GitHubPullRequestActivity, GitHubFailure> | null,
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

/** `a`, `a and b`, `a, b and c`, `a, b, c and 4 more`. `unnamed` counts more that the list does
 * not hold, into the same "and N more". */
export function nameList(names: readonly string[], unnamed = 0): string {
  const shown = names.slice(0, NAMES_SHOWN);
  const more = names.length - shown.length + unnamed;
  if (more > 0) {
    return `${shown.join(", ")} and ${more} more`;
  }
  if (shown.length <= 1) {
    return shown[0] ?? "";
  }
  return `${shown.slice(0, -1).join(", ")} and ${shown.at(-1) ?? ""}`;
}

/** One item of the status strip: its words, and the detail its tooltip adds, or null for none. */
export type StripItem = { text: string; tooltip: string | null };

// --- the stack ------------------------------------------------------------------------------

/** One layer of the stack item: its number, linked unless it is this pull request, and what its
 * tooltip says. */
export type StackLayerLink = {
  position: number;
  number: number;
  title: string;
  current: boolean;
  /** "Merged" or "Closed"; null while open. */
  state: string | null;
};

/** The stack item: where this pull request stands (`Layer 2 of 3`), and, behind it, what the stack
 * is and each layer GitHub listed, bottom first, so the reader can step to any of them. */
export type StackItem = StripItem & { layers: readonly StackLayerLink[] };

export function stackItem(
  stack: GitHubPullRequestStack | null | undefined,
  pr: PullRequest,
): StackItem | null {
  if (stack === null || stack === undefined) {
    return null;
  }
  const into = stack.trunk === null ? "" : ` into ${stack.trunk}`;
  return {
    text: `Layer ${stack.position} of ${stack.size}`,
    tooltip: `A stack of ${countLabel(stack.size, "pull request")}${into}. Layer 1 merges first.`,
    layers: stack.layers.map((layer) => ({
      position: layer.position,
      number: layer.number,
      title: layer.title,
      current: layer.number === pr.number,
      state: layer.state === "merged" ? "Merged" : layer.state === "closed" ? "Closed" : null,
    })),
  };
}

// --- checks ---------------------------------------------------------------------------------

/** The checks item: the rollup in words and counts, drawn in `tone`'s ink, linking to the pull
 * request's Checks tab. */
export type ChecksItem = StripItem & { tone: Exclude<GitHubChecks["state"], "none"> };

/** The checks item, or null when the pull request has no checks. Its tooltip names the failing
 * checks, and says when the checks ran on a newer commit than the one the review read: `head` is
 * GitHub's head now, the one the checks ran on, and `reviewedHead` the one the review read. */
export function checksItem(
  checks: GitHubChecks,
  head: CommitSha | null,
  reviewedHead: CommitSha | null,
): ChecksItem | null {
  const { passing, failing, running, skipped } = checks.counts;
  const total = passing + failing + running + skipped;
  const failingNames = checks.checks
    .filter((check) => check.outcome === "failing")
    .map((check) => check.name);
  const notes = [
    ...(checks.state === "failing" && failingNames.length > 0
      ? [`Failing: ${nameList(failingNames, Math.max(0, failing - failingNames.length))}.`]
      : []),
    ...(head !== null && reviewedHead !== null && head !== reviewedHead
      ? ["They ran on the newest commit, not the one this review read."]
      : []),
  ];
  const tooltip = notes.length === 0 ? null : notes.join(" ");
  switch (checks.state) {
    case "none":
      return null;
    case "passing":
      return { tone: "passing", text: passingSummary(checks.counts), tooltip };
    case "failing":
      return {
        tone: "failing",
        text:
          failing === 0 || failing === total
            ? `${failing === 0 ? "Checks" : countLabel(failing, "check")} failing`
            : `${failing} of ${total} checks failing`,
        tooltip,
      };
    case "running":
      return {
        tone: "running",
        text: `Checks running, ${total - running} of ${total} done`,
        tooltip,
      };
  }
}

/** GitHub rolls a run where every check was skipped up as passing: say what happened, not
 * "0 checks passing". */
function passingSummary(counts: GitHubChecks["counts"]): string {
  if (counts.passing === 0) {
    return counts.skipped > 0 ? `${countLabel(counts.skipped, "check")} skipped` : "Checks passing";
  }
  return counts.skipped > 0
    ? `${countLabel(counts.passing, "check")} passing, ${counts.skipped} skipped`
    : `${countLabel(counts.passing, "check")} passing`;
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

/** The reviewers item: the verdicts others gave, as `kim requested changes, lee approved`. A
 * request for changes leads, because it is the one a reader must not miss, and an approval beside
 * it does not clear it. Its tooltip holds the rest: who only commented (`coderabbitai (bot)
 * commented`) and who is still asked (`Waiting on platform (team)`). Neither changes how the reader
 * reads this review, and both made the strip wrap at full width. Comments lead the item only when
 * nobody gave a verdict; `No reviews yet` when nobody has reviewed. Null when GitHub said neither. */
export function reviewersItem(
  reviews: readonly GitHubReview[] | null,
  requested: readonly GitHubRequestedReviewer[] | null,
  me: string | null,
): StripItem | null {
  if (reviews === null && requested === null) {
    return null;
  }
  const by = (state: GitHubReview["state"]): string[] =>
    (reviews ?? []).filter((review) => review.state === state).map((r) => reviewerName(r, me));
  const asked = (requested ?? []).map((reviewer) => requestedName(reviewer, me));
  const waiting = asked.length === 0 ? [] : [`Waiting on ${nameList(asked)}.`];
  const verdicts = [
    ...group(by("changesRequested"), "requested changes"),
    ...group(by("approved"), "approved"),
  ];
  const comments = group(by("commented"), "commented");
  const tooltip = (notes: readonly string[]): string | null =>
    notes.length === 0 ? null : notes.join(" ");
  if (verdicts.length > 0) {
    return {
      text: verdicts.join(", "),
      tooltip: tooltip([...comments.map((words) => `${words}.`), ...waiting]),
    };
  }
  if (comments.length > 0) {
    return { text: comments.join(""), tooltip: tooltip(waiting) };
  }
  if (reviews !== null) {
    return { text: "No reviews yet", tooltip: tooltip(waiting) };
  }
  return asked.length === 0 ? null : { text: `Waiting on ${nameList(asked)}`, tooltip: null };
}

/** One reviewer as a face: their picture (when GitHub gave one), their name for the initial that
 * stands in for it, and where they stand. */
export type ReviewerFace = {
  key: string;
  name: string;
  avatar: string | null;
  stand: "changesRequested" | "approved" | "commented" | "waiting";
};

const STAND_ORDER: readonly ReviewerFace["stand"][] = [
  "changesRequested",
  "approved",
  "commented",
  "waiting",
];

/** Everyone who reviewed or is asked to, as faces: changes requested first, then approvals,
 * comments, and who is still asked; anyone who already reviewed is not also shown waiting. */
export function reviewerFaces(
  reviews: readonly GitHubReview[] | null,
  requested: readonly GitHubRequestedReviewer[] | null,
  me: string | null,
): readonly ReviewerFace[] {
  const reviewed = (reviews ?? []).map(
    (review, index): ReviewerFace => ({
      key: `r${index}:${review.login ?? ""}`,
      name: reviewerName(review, me),
      avatar: review.avatar ?? null,
      stand: review.state,
    }),
  );
  const seen = new Set(
    (reviews ?? []).flatMap((review) =>
      review.login === null ? [] : [review.login.toLowerCase()],
    ),
  );
  const waiting = (requested ?? [])
    .filter((reviewer) => reviewer.kind === "team" || !seen.has(reviewer.name.toLowerCase()))
    .map(
      (reviewer, index): ReviewerFace => ({
        key: `q${index}:${reviewer.name}`,
        name: requestedName(reviewer, me),
        avatar: reviewer.avatar ?? null,
        stand: "waiting",
      }),
    );
  return [...reviewed, ...waiting].toSorted(
    (left, right) => STAND_ORDER.indexOf(left.stand) - STAND_ORDER.indexOf(right.stand),
  );
}

function group(names: readonly string[], verb: string): string[] {
  return names.length === 0 ? [] : [`${nameList(names)} ${verb}`];
}

// --- conversations --------------------------------------------------------------------------

/** How many of the pull request's conversations are still open: `1 open conversation`, or, when
 * GitHub has more threads than it named, `At least 3 open conversations`. Null when none of the
 * named ones is open: the item answers "is a finding already being discussed", and with nothing
 * open there is nothing to read. */
export function openConversations(
  threads: readonly GitHubReviewThread[] | null,
  threadCount: number | null,
): string | null {
  if (threads === null || threadCount === null) {
    return null;
  }
  const open = threads.filter((thread) => !thread.resolved).length;
  if (open === 0) {
    return null;
  }
  const count = countLabel(open, "open conversation");
  return threads.length >= threadCount ? count : `At least ${count}`;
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

/** What the description fold draws: nothing for a reader who is not signed in, whose overview
 * shows the pull request's name and facts and nothing of what is happening on it; its row held
 * while GitHub's account of the pull request, which carries the description, is on its way, so
 * the agent's title does not jump when it lands; nothing when there is no description (or GitHub
 * gave no account); or the description as the fold renders it (`descriptionMarkdown`), whose it
 * is, and whether main cut it short at the wire's bound (`PULL_REQUEST_BODY_MAX`), so the rest is
 * only on GitHub. */
export type DescriptionView =
  | { kind: "waiting" }
  | { kind: "none" }
  | { kind: "shown"; text: string; author: string | null; cutShort: boolean };

export function descriptionView(
  info: Loadable<GitHubPullRequestInfo> | null,
  signedIn: boolean,
): DescriptionView {
  if (!signedIn) {
    return { kind: "none" };
  }
  if (info === null) {
    return { kind: "waiting" };
  }
  switch (info.phase) {
    case "idle":
    case "loading":
      return { kind: "waiting" };
    case "failed":
      return { kind: "none" };
    case "loaded": {
      const text = descriptionMarkdown(info.value.body);
      return text === ""
        ? { kind: "none" }
        : {
            kind: "shown",
            text,
            author: info.value.author,
            cutShort: info.value.body.length >= PULL_REQUEST_BODY_MAX,
          };
    }
  }
}

/** The fold's label: whose description it is, when GitHub said. */
export function descriptionLabel(author: string | null): string {
  return author === null ? "Description" : `${author}'s description`;
}
