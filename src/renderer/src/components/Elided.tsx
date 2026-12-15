import type { ReactElement } from "react";
import { cn } from "@/lib/utils";

type ElidedEnd = "front" | "end";

type ElidedProps = {
  text: string;
  from: ElidedEnd;
  className?: string;
};

// rtl moves the ellipsis to the front; the dir="ltr" span isolates the text from the rtl paragraph.
// The empty inline-block is the line's first item, so Chromium drops it, not a letter, for the ellipsis.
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
