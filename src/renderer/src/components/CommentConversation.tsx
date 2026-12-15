import { pullRequestKey } from "../../../shared/pull-request";
import { useMemo, type ReactElement } from "react";
import { ExternalLink } from "lucide-react";
import type { Comment } from "../../../shared/review";
import type { GitHubReviewThread } from "../../../shared/github-ipc";
import { connectedLogin } from "../../../shared/github-posting";
import { conversationNote } from "@/lib/github-post-sheet";
import { postedStateOf } from "@/lib/github-posting";
import { overlappingThreads } from "@/lib/pull-request-activity";
import { cn } from "@/lib/utils";
import { useGitHubStore } from "@/stores/github";
import { usePullRequestFactsStore } from "@/stores/pull-request-facts";
import { selectActiveSlice, useReviewStore, selectActivePr } from "@/stores/review";

const NO_THREADS: readonly GitHubReviewThread[] = [];

type ConversationNote = { text: string; url: string | null };

export function CardConversation({ comment }: { comment: Comment }): ReactElement | null {
  const pr = useReviewStore(selectActivePr);
  const reviewedHead = useReviewStore(
    (state) => selectActiveSlice(state)?.reviewOrigin?.reviewedHead ?? null,
  );
  const posted = useReviewStore((state) => {
    const slice = selectActiveSlice(state);
    return slice !== null && postedStateOf(slice.posting, comment.id) !== null;
  });
  const activity = usePullRequestFactsStore((state) =>
    pr === null ? null : (state.facts[pullRequestKey(pr)]?.activity ?? null),
  );
  const status = useGitHubStore((state) => state.status);
  const note = useMemo(() => {
    if (pr === null || posted || activity?.phase !== "loaded") {
      return null;
    }
    return conversationNote(
      overlappingThreads({
        threads: activity.value.threads ?? NO_THREADS,
        comments: [comment],
        head: activity.value.head,
        reviewedHead,
        me: connectedLogin(status),
      }),
    );
  }, [activity, comment, posted, pr, reviewedHead, status]);
  if (note === null) {
    return null;
  }
  return <ConversationLine note={note} className="-mt-1.5 px-4 pb-1.5" />;
}

export function ConversationLine({
  note,
  className,
}: {
  note: ConversationNote;
  className?: string;
}): ReactElement {
  return (
    <p className={cn("text-xs leading-snug text-text-faint", className)}>
      {note.url === null ? (
        note.text
      ) : (
        <a
          href={note.url}
          className="inline-flex items-center gap-1 underline decoration-text-faint underline-offset-2 hover:text-foreground hover:decoration-foreground"
        >
          {note.text}
          <ExternalLink aria-hidden="true" className="size-3" />
        </a>
      )}
    </p>
  );
}
