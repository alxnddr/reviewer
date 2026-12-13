import type { ReactElement } from "react";
import { cn } from "@/lib/utils";

// A path's directory, drawn so that when it does not fit it gives up its *front* (`…/lib/diff`):
// its tail is the part that says which directory it is, and its head is the part every path in
// the repository shares. The rail's file heading (`CommentsPanel.tsx`) and a code figure's
// caption (`document/FigureCaption.tsx`) both draw a directory this way, through this one span.
//
// `direction: rtl` on the box is what moves the ellipsis to the start, and `text-left` keeps a
// short directory against whatever it sits beside instead of drifting to the far edge. The text
// itself is an inner `dir="ltr"` span, which HTML isolates, because without it the bidi algorithm
// lays the text out in the box's rtl paragraph: a leading neutral character takes the paragraph's
// direction and is drawn at the far end, so `.github/workflows` reads `github/workflows.` (as do
// `_build/…` and `@types/…`), and a segment of digits keeps the paragraph's order against the
// next, so `2024/notes` reads `notes/2024`. Measured in the preview, in the caption and the rail
// heading, before the isolate went in. Rejected: left-to-right marks around the text, which ride
// into a copy of the words; and `unicode-bidi: plaintext` on the box, which would take the
// paragraph's direction from its first strong letter, making it ltr and sending the ellipsis back
// to the end.
//
// The empty inline-block before the text is the line's first item, at its start (right) edge.
// Chromium keeps a line's first glyph or atomic inline rather than hide it for an ellipsis, so in
// a box too narrow for the ellipsis and a letter, the text's last letter drew where the ellipsis
// should have (measured: `n/FigureCaption.tsx`, a directory cut to nothing that reads as one
// called `n`). The zero-width box is now what is kept, and the ellipsis draws beside it.

/** A directory that elides from its front; `className` sizes the box and sets its type. */
export function ElidedDirectory({
  dir,
  className,
}: {
  dir: string;
  className?: string;
}): ReactElement {
  return (
    <span className={cn("min-w-0 truncate text-left [direction:rtl]", className)}>
      <span className="inline-block" />
      <span dir="ltr">{dir}</span>
    </span>
  );
}
