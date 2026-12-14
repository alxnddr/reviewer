import type { ReactElement } from "react";
import { cn } from "@/lib/utils";

// One run of text that, when it does not fit its box, gives up one end and draws an ellipsis
// there: its `end` (`EmbedFrame.sty…`), or its `front` (`…/lib/diff`). A path's directory gives up
// its front, because its tail is the part that says which directory it is and its head is the
// part every path in the repository shares; a file name gives up its end. The rail's file heading
// (`CommentsPanel.tsx`) draws a directory with this, and `ElidedPath.tsx` a directory and a name.
//
// `direction: rtl` on the box is what moves the ellipsis to the front, and `text-left` keeps a
// short run against whatever it sits beside instead of drifting to the far edge. The text itself
// is an inner `dir="ltr"` span, which HTML isolates, because without it the bidi algorithm lays the
// text out in the box's rtl paragraph: a leading neutral character takes the paragraph's direction
// and is drawn at the far end, so `.github/workflows` reads `github/workflows.` (as do `_build/…`
// and `@types/…`), and a segment of digits keeps the paragraph's order against the next, so
// `2024/notes` reads `notes/2024`. Measured in the preview, in the caption and the rail heading,
// before the isolate went in. Rejected: left-to-right marks around the text, which ride into a copy
// of the words; and `unicode-bidi: plaintext` on the box, which would take the paragraph's
// direction from its first strong letter, making it ltr and sending the ellipsis back to the end.
//
// The empty inline-block before the text is the line's first item, at its start edge (the right
// for `front`, the left for `end`). Chromium keeps a line's first glyph or atomic inline rather
// than hide it for an ellipsis, so in a box too narrow for the ellipsis and a letter, a letter drew
// where the ellipsis should have: a directory cut to nothing read as one called `n`
// (`n/FigureCaption.tsx`), and a name cut to nothing as its slash or first letter with no ellipsis
// (`…/:83-91`, `a.:1-3`), both measured in a figure's caption. The zero-width box is now what is
// kept, and the ellipsis draws beside it. Both ends take the guard from here, so it is one trick
// with one explanation, not a copy per caller.

/** Which end of the text gives way when the box is too narrow for it. */
type ElidedEnd = "front" | "end";

type ElidedProps = {
  text: string;
  from: ElidedEnd;
  className?: string;
};

/** A run of text that elides from `from`; `className` sizes the box and sets its type. */
export function Elided({ text, from, className }: ElidedProps): ReactElement {
  return (
    <span
      className={cn("min-w-0 truncate text-left", from === "front" && "[direction:rtl]", className)}
    >
      <span className="inline-block" />
      <span dir="ltr">{text}</span>
    </span>
  );
}
