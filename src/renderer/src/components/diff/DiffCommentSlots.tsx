import {
  useCallback,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import type { CodeViewProps } from "@pierre/diffs/react";
import type { CommentProse, ReviewAnchor } from "../../../../shared/review";
import type {
  CommentDraft,
  CommentEditTarget,
  DiffSlot,
} from "../../../../shared/diff/comment-annotations";
import type { ReferenceSpan } from "../../../../shared/markdown";
import type { CommentDiscard } from "../../../../shared/comment-discard";
import { CommentEditor } from "@/components/CommentEditor";
import { CommentThread } from "@/components/CommentThread";
import { MovedBlockNote } from "@/components/diff/MovedBlockNote";
import { selectActiveSlice, useReviewStore } from "@/stores/review";

type AnnotationRenderer = NonNullable<CodeViewProps<DiffSlot>["renderAnnotation"]>;

type CommentSlots = {
  editing: CommentEditTarget | null;
  draft: CommentDraft | null;
  openDraft: (fileId: string, anchor: ReviewAnchor) => void;
  renderAnnotation: AnnotationRenderer;
};

type CommentSlotHandlers = {
  onAddComment: (anchor: ReviewAnchor, body: string) => void;
  onEditComment: (commentId: string, field: CommentProse, text: string) => void;
  onDiscardComment: (commentId: string) => void;
  onSetCommentDiscard: (commentId: string, discard: CommentDiscard | null) => void;
  onFollowMove: (path: string, span: ReferenceSpan) => void;
};

function FocusedCommentThread(
  props: Omit<ComponentProps<typeof CommentThread>, "active">,
): ReactElement {
  // Reads its own ring from the store so a focus move changes no diff item.
  const active = useReviewStore(
    (state) => selectActiveSlice(state)?.activeCommentId === props.comment.id,
  );
  return <CommentThread {...props} active={active} />;
}

export function useCommentSlots({
  onAddComment,
  onEditComment,
  onDiscardComment,
  onSetCommentDiscard,
  onFollowMove,
}: CommentSlotHandlers): CommentSlots {
  const [editing, setEditing] = useState<CommentEditTarget | null>(null);
  const [draft, setDraft] = useState<CommentDraft | null>(null);

  const openDraft = useCallback((fileId: string, anchor: ReviewAnchor) => {
    setEditing(null);
    setDraft({ fileId, anchor });
  }, []);
  const openEdit = useCallback((commentId: string, field: CommentProse) => {
    setDraft(null);
    setEditing({ commentId, field });
  }, []);

  const renderAnnotation = useCallback<AnnotationRenderer>(
    (annotation): ReactNode => {
      const slot = annotation.metadata;
      if (slot.kind === "moved") {
        return <MovedBlockNote slot={slot} onFollow={onFollowMove} />;
      }
      if (slot.kind === "draft") {
        return (
          <CommentAnnotationFrame twoColumn={slot.twoColumn}>
            <CommentEditor
              field="body"
              initialText=""
              saveLabel="Comment"
              onSave={(body) => {
                onAddComment(slot.anchor, body);
                setDraft(null);
              }}
              onCancel={() => setDraft(null)}
            />
          </CommentAnnotationFrame>
        );
      }
      if (slot.editing === "body") {
        return (
          <CommentAnnotationFrame twoColumn={slot.twoColumn}>
            <CommentEditor
              field="body"
              initialText={slot.comment.body}
              saveLabel="Save"
              onSave={(body) => {
                onEditComment(slot.comment.id, "body", body);
                setEditing(null);
              }}
              onCancel={() => setEditing(null)}
            />
          </CommentAnnotationFrame>
        );
      }
      return (
        <CommentAnnotationFrame twoColumn={slot.twoColumn}>
          <FocusedCommentThread
            comment={slot.comment}
            outdated={slot.outdated}
            discard={slot.discard}
            editingPostable={slot.editing === "postable"}
            onEdit={(field) => openEdit(slot.comment.id, field)}
            onSavePostable={(postable) => {
              onEditComment(slot.comment.id, "postable", postable);
              setEditing(null);
            }}
            onCancelEdit={() => setEditing(null)}
            onDiscard={() => onDiscardComment(slot.comment.id)}
            onToggleDiscard={() =>
              onSetCommentDiscard(slot.comment.id, slot.discard === null ? { note: null } : null)
            }
          />
        </CommentAnnotationFrame>
      );
    },
    [openEdit, onAddComment, onEditComment, onDiscardComment, onSetCommentDiscard, onFollowMove],
  );

  return { editing, draft, openDraft, renderAnnotation };
}

type CommentAnnotationFrameProps = { twoColumn: boolean; children: ReactNode };

function CommentAnnotationFrame({
  twoColumn,
  children,
}: CommentAnnotationFrameProps): ReactElement {
  return (
    <div className="bg-comment-band py-3 pr-4 pl-14">
      <div className={twoColumn ? "max-w-5xl" : "max-w-2xl"}>{children}</div>
    </div>
  );
}
