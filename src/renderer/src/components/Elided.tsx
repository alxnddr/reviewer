import type { ReactElement } from "react";
import { cn } from "@/lib/utils";

type ElidedEnd = "front" | "end";

type ElidedProps = {
  text: string;
  from: ElidedEnd;
  className?: string;
};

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
