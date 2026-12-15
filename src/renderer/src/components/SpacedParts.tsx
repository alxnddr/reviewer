import { Fragment, type ReactElement } from "react";
import { cn } from "@/lib/utils";

export function SpacedParts({
  parts,
  restClassName,
}: {
  parts: readonly string[];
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
