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

const NAMES_SHOWN = 3;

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

export type StripItem = { text: string; tooltip: string | null };

export type StackLayerLink = {
  position: number;
  number: number;
  title: string;
  current: boolean;
  state: string | null;
};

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

export type ChecksItem = StripItem & { tone: Exclude<GitHubChecks["state"], "none"> };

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

function passingSummary(counts: GitHubChecks["counts"]): string {
  if (counts.passing === 0) {
    return counts.skipped > 0 ? `${countLabel(counts.skipped, "check")} skipped` : "Checks passing";
  }
  return counts.skipped > 0
    ? `${countLabel(counts.passing, "check")} passing, ${counts.skipped} skipped`
    : `${countLabel(counts.passing, "check")} passing`;
}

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

export type OverlapThread = { label: string; author: string; url: string | null };

export type OverlapInput = {
  threads: readonly GitHubReviewThread[];
  comments: readonly Comment[];
  head: CommitSha | null;
  reviewedHead: CommitSha | null;
  me: string | null;
};

function sideOf(thread: GitHubReviewThread): ReviewSide {
  switch (thread.side) {
    case "LEFT":
      return "deletions";
    case "RIGHT":
      return "additions";
  }
}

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

type TextSpan = { start: number; end: number };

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

export function descriptionLabel(author: string | null): string {
  return author === null ? "Description" : `${author}'s description`;
}
