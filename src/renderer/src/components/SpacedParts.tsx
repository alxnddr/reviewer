import { Fragment, type ReactElement } from "react";
import { cn } from "@/lib/utils";

/** Short facts on one line, set apart by space alone: no separator character between them. A real
 * space is kept so copied or read-aloud text does not run the parts together. */
export function SpacedParts({
  parts,
  restClassName,
}: {
  parts: readonly string[];
  /** The ink of every part after the first, when it should step back from the first. */
  restClassName?: string;
}): ReactElement {
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={`${index}:${part}`}>
          {index > 0 && " "}
          <span className={cn(index > 0 && "ml-2", index > 0 && restClassName)}>{part}</span>
        </Fragment>
      ))}
    </>
  );
}
