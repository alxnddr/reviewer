import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { DISCARD_NOTE_MAX } from "../../../shared/review-progress";
import { type SummaryRow } from "@/lib/summary";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { CommentMark } from "@/components/CommentMark";
import { useReviewStore } from "@/stores/review";

export function TriageFoot({
  row,
  children,
}: {
  row: SummaryRow;
  children: ReactNode;
}): ReactElement {
  const focusFinding = useReviewStore((state) => state.focusFinding);
  const discardFinding = useReviewStore((state) => state.discardFinding);
  const setCommentDiscard = useReviewStore((state) => state.setCommentDiscard);
  const [editingNote, setEditingNote] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const { comment, discard } = row;
  const discardWith = (note: string | null): void => {
    setEditingNote(false);
    focusFinding(comment.id);
    discardFinding(comment.id, note);
  };
  const noteLabel = discard?.note == null ? "Add note…" : "Edit note…";
  return (
    <div className="space-y-2">
      <CommentMark discard={discard} />
      <div className="flex items-center gap-2">
        {discard === null ? (
          <Button
            variant="outline"
            size="sm"
            className="font-normal"
            // With the note editor open, Discard keeps what was typed.
            onClick={() => discardWith(noteRef.current?.value ?? null)}
          >
            Discard
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="font-normal"
            onClick={() => {
              setEditingNote(false);
              setCommentDiscard(comment.id, null);
            }}
          >
            Restore
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="font-normal text-text-muted"
          aria-expanded={editingNote}
          onClick={() => setEditingNote((was) => !was)}
        >
          {noteLabel}
        </Button>
        {children}
      </div>
      {editingNote && (
        <NoteEditor
          textareaRef={noteRef}
          initialText={discard?.note ?? ""}
          saveLabel={discard === null ? "Discard with note" : "Save"}
          onSave={discardWith}
          onCancel={() => setEditingNote(false)}
        />
      )}
    </div>
  );
}

function NoteEditor({
  textareaRef,
  initialText,
  saveLabel,
  onSave,
  onCancel,
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  initialText: string;
  saveLabel: string;
  onSave: (note: string) => void;
  onCancel: () => void;
}): ReactElement {
  const save = (): void => onSave(textareaRef.current?.value ?? "");
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    textarea?.focus();
    textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
  }, [textareaRef]);
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        ref={textareaRef}
        defaultValue={initialText}
        maxLength={DISCARD_NOTE_MAX}
        rows={2}
        aria-label="Note for the agent"
        placeholder="Why this is not worth acting on — the agent reads it before its next review"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            save();
          }
        }}
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" onClick={save}>
          {saveLabel}
        </Button>
      </div>
    </div>
  );
}
