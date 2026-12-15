import { findingMatches, type TagLocation } from "../../../shared/document-components";
import type { Comment } from "../../../shared/review";

export type FindingLinks = {
  comments: readonly Comment[];
  onOpen: (commentId: string) => void;
};

export function findingTarget(comments: readonly Comment[], location: TagLocation): Comment | null {
  const matches = findingMatches(comments, location);
  const [comment] = matches;
  return matches.length === 1 && comment !== undefined ? comment : null;
}
