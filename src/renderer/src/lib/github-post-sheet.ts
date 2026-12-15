import {
  POST_BATCH_MAX,
  type GitHubCommentUrl,
  type PostedCommentState,
} from "../../../shared/github-posting";
import { isDiscarded, type CommentDiscards } from "../../../shared/comment-discard";
import { hasPostable } from "../../../shared/postable-comment";
import type { Comment } from "../../../shared/review";
import type { GitHubCheckState } from "./github-links";
import {
  cardNote,
  editedSincePosted,
  notInGitHubDiff,
  pendingCount,
  postedStateOf,
  postedUrlOf,
  type CardNote,
  type PostingState,
} from "./github-posting";
import { overlappingThreads, type OverlapInput, type OverlapThread } from "./pull-request-activity";

export type PostSheetAction = "holdBack" | "post" | "include" | "removeDraft";

export type PostSheetRow =
  | {
      group: "ready";
      comment: Comment;
      lastFailure: CardNote | null;
      conversations: readonly OverlapThread[];
      actions: readonly PostSheetAction[];
    }
  | {
      group: "heldBack";
      comment: Comment;
      conversations: readonly OverlapThread[];
      actions: readonly PostSheetAction[];
    }
  | {
      group: "onGitHub";
      comment: Comment;
      state: PostedCommentState;
      url: GitHubCommentUrl | null;
      edited: boolean;
      actions: readonly PostSheetAction[];
    }
  | { group: "cannotPost"; comment: Comment; actions: readonly PostSheetAction[] };

export type PostSheetGroup = PostSheetRow["group"];

export type ConversationsOnGitHub = Omit<OverlapInput, "comments">;

export type PostSheetInput = {
  comments: readonly Comment[];
  posting: PostingState;
  check: GitHubCheckState | null;
  discards: CommentDiscards;
  conversations: ConversationsOnGitHub | null;
  canPostHere: boolean;
};

export type PostSheet = {
  rows: readonly PostSheetRow[];
  batch: readonly Comment[];
  readyCount: number;
  pending: number;
};

function conversationsAt(
  comment: Comment,
  conversations: ConversationsOnGitHub | null,
): readonly OverlapThread[] {
  return conversations === null
    ? []
    : overlappingThreads({ ...conversations, comments: [comment] });
}

function sheetRow(comment: Comment, input: PostSheetInput): PostSheetRow {
  const { posting, canPostHere } = input;
  const state = postedStateOf(posting, comment.id);
  if (state !== null) {
    return {
      group: "onGitHub",
      comment,
      state,
      url: postedUrlOf(posting, comment.id),
      edited: editedSincePosted(posting, comment),
      actions: state === "pending" && canPostHere ? ["removeDraft"] : [],
    };
  }
  if (notInGitHubDiff(comment, posting, input.check)) {
    return { group: "cannotPost", comment, actions: [] };
  }
  const conversations = conversationsAt(comment, input.conversations);
  if (isDiscarded(input.discards, comment)) {
    return { group: "heldBack", comment, conversations, actions: ["include"] };
  }
  return {
    group: "ready",
    comment,
    lastFailure: cardNote(posting, comment.id),
    conversations,
    actions: canPostHere ? ["holdBack", "post"] : ["holdBack"],
  };
}

export function postSheet(input: PostSheetInput): PostSheet {
  const rows = input.comments.flatMap((comment) =>
    hasPostable(comment) ? [sheetRow(comment, input)] : [],
  );
  const batch = postAllBatch(rows);
  return {
    rows,
    batch,
    readyCount: rows.filter((row) => row.group === "ready").length,
    pending: pendingCount(input.posting),
  };
}

export function rowsIn<Group extends PostSheetGroup>(
  rows: readonly PostSheetRow[],
  group: Group,
): Extract<PostSheetRow, { group: Group }>[] {
  return rows.filter((row): row is Extract<PostSheetRow, { group: Group }> => row.group === group);
}

export function postAllBatch(rows: readonly PostSheetRow[]): Comment[] {
  return rowsIn(rows, "ready")
    .map((row) => row.comment)
    .slice(0, POST_BATCH_MAX);
}

export function postBatchLabel(batch: number, ready: number): string {
  if (batch < ready) {
    return `Post ${batch} of ${ready}`;
  }
  return batch === 1 ? "Post 1 as a draft" : `Post ${batch} as drafts`;
}

type ConversationNote = { text: string; url: string | null };

export function conversationNote(threads: readonly OverlapThread[]): ConversationNote | null {
  const [first] = threads;
  if (first === undefined) {
    return null;
  }
  const authors = [...new Set(threads.map((thread) => thread.author))];
  const [only] = authors;
  if (authors.length === 1 && only !== undefined) {
    const one = threads.length === 1;
    const what = one ? "an open conversation" : "open conversations";
    return {
      text: only === "you" ? `You have ${what} here` : `${only} has ${what} here`,
      url: first.url,
    };
  }
  const named = authors.map((author) => (author === "you" ? "You" : author));
  const joined = `${named.slice(0, -1).join(", ")} and ${named.at(-1) ?? ""}`;
  return { text: `${joined} have open conversations here`, url: first.url };
}
