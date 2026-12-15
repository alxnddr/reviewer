import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import type { CommentProse } from "../../../shared/review";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type CommentEditorProps = {
  field: CommentProse;
  initialText: string;
  saveLabel: string;
  onSave: (text: string) => void;
  onCancel: () => void;
};

function editorFace(field: CommentProse): {
  surface: string;
  inner: string;
  text: string;
  placeholder: string;
  label: string;
  removable: boolean;
} {
  switch (field) {
    case "body":
      return {
        surface:
          "rounded-lg border border-border-strong bg-comment-surface shadow-surface transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
        inner: "px-4 py-3",
        text: "text-base md:text-base",
        placeholder: "Leave a comment",
        label: "Comment body",
        removable: false,
      };
    case "postable":
      return {
        surface: "",
        inner: "",
        text: "text-sm md:text-sm",
        placeholder: "The comment as you would post it to the change's author",
        label: "Comment for the author",
        removable: true,
      };
  }
}

export function CommentEditor({
  field,
  initialText,
  saveLabel,
  onSave,
  onCancel,
}: CommentEditorProps): ReactElement {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [empty, setEmpty] = useState(initialText.trim() === "");
  const face = editorFace(field);
  const removing = empty && face.removable;

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (textarea === null) {
      return;
    }
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, []);

  const save = (): void => {
    const text = textareaRef.current?.value ?? "";
    if (text.trim() !== "" || face.removable) {
      onSave(text);
    }
  };

  return (
    <div className={cn("font-sans", face.surface)}>
      <div className={cn("flex flex-col gap-2", face.inner)}>
        <Textarea
          ref={textareaRef}
          defaultValue={initialText}
          onInput={(event) => setEmpty(event.currentTarget.value.trim() === "")}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onCancel();
            } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              save();
            }
          }}
          rows={3}
          placeholder={face.placeholder}
          aria-label={face.label}
          className={cn(
            "min-h-16 rounded-none border-0 bg-transparent p-0 shadow-none focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent",
            face.text,
          )}
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant={removing ? "destructive" : "default"}
            onClick={save}
            disabled={empty && !face.removable}
          >
            {removing ? "Remove" : saveLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
