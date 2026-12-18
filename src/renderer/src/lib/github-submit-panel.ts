import {
  submissionNeedsContent,
  type GitHubPostFailure,
  type ReviewSubmission,
} from "../../../shared/github-posting";
import { countLabel } from "../../../shared/plural";
import type { SubmitChoice } from "./github-posting";

type SubmitPanelInput = {
  choice: SubmitChoice;
  posting: number;
  pending: number;
  ownPullRequest: boolean;
};

export type SubmitPanel = {
  whatGoes: string;
  blocked: Extract<GitHubPostFailure["code"], "ownPullRequest" | "nothingToSubmit"> | null;
};

export function submitPanel(input: SubmitPanelInput): SubmitPanel {
  const { posting, pending } = input;
  return { whatGoes: whatGoes(posting, pending), blocked: submitBlock(input) };
}

function submitBlock({
  choice,
  posting,
  pending,
  ownPullRequest,
}: SubmitPanelInput): SubmitPanel["blocked"] {
  if (ownPullRequest && choice.submitAs !== "comment") {
    return "ownPullRequest";
  }
  const empty = posting + pending === 0 && choice.summary.trim() === "";
  return submissionNeedsContent(choice.submitAs) && empty ? "nothingToSubmit" : null;
}

function whatGoes(posting: number, pending: number): string {
  const already = pending === 1 ? "the one already pending" : `the ${pending} already pending`;
  if (posting > 0 && pending > 0) {
    return `Posts ${countLabel(posting, "comment")}, then submits ${posting === 1 ? "it" : "them"} with ${already} on GitHub.`;
  }
  if (posting > 0) {
    return `Posts ${countLabel(posting, "comment")} and submits ${posting === 1 ? "it" : "them"} with your review.`;
  }
  if (pending > 0) {
    return pending === 1
      ? "Submits the comment pending on GitHub."
      : `Submits the ${pending} comments pending on GitHub.`;
  }
  return "No comments go with it.";
}

export function submittedSentence(submitAs: ReviewSubmission, comments: number): string {
  const what = submittedAs(submitAs);
  return comments === 0 ? `${what}.` : `${what}, with ${countLabel(comments, "comment")}.`;
}

function submittedAs(submitAs: ReviewSubmission): string {
  switch (submitAs) {
    case "comment":
      return "Your review was submitted as a comment";
    case "approve":
      return "You approved the pull request";
    case "requestChanges":
      return "You requested changes";
  }
}

type SubmitButtonInput = {
  busy: boolean;
  canPostHere: boolean;
  posting: number;
  pending: number;
};

export type SubmitButton =
  | { kind: "posting" }
  | { kind: "blocked" }
  | { kind: "ready"; going: number };

export function submitButton({
  busy,
  canPostHere,
  posting,
  pending,
}: SubmitButtonInput): SubmitButton {
  if (busy) {
    return { kind: "posting" };
  }
  return canPostHere ? { kind: "ready", going: posting + pending } : { kind: "blocked" };
}
