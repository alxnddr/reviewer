import type { ReactElement } from "react";
import { Elided } from "@/components/Elided";
import { splitPath } from "@/lib/split-path";
import { cn } from "@/lib/utils";

// Geist's ellipsis is 0.572em wide; 0.65em fits it alone.
const KEEPS_ELLIPSIS = "min-w-[0.65em]";
const NAME_LEAVES = "max-w-[calc(100%_-_0.65em)]";

export function ElidedPath({ path, marker }: ElidedPathProps): ReactElement {
  const { dir, name } = splitPath(path);
  return (
    <span className="grid min-w-0 grid-cols-[minmax(0,max-content)] items-baseline">
      <span
        aria-hidden="true"
        className="pointer-events-none col-start-1 row-start-1 flex min-w-0 items-baseline select-none"
      >
        {dir !== "" && <Elided text={dir} from="front" className={KEEPS_ELLIPSIS} />}
        <span
          className={cn("flex shrink-0 items-baseline", dir === "" ? "max-w-full" : NAME_LEAVES)}
        >
          {dir !== "" && <span className="shrink-0">/</span>}
          <Elided text={name} from="end" className={KEEPS_ELLIPSIS} />
          <span className="shrink-0 font-mono text-text-faint">{marker}</span>
        </span>
      </span>
      {/* The visible parts are aria-hidden; this transparent run carries copy, selection and a11y. First in the cell because Chromium hit-tests past the end to the first child. */}
      <span className="order-first col-start-1 row-start-1 min-w-0 overflow-hidden whitespace-nowrap text-transparent forced-color-adjust-none">
        {dir !== "" && (
          <>
            {dir}
            <span className="[font-kerning:none]">/</span>
          </>
        )}
        {name}
        <span className="font-mono">{marker}</span>
      </span>
    </span>
  );
}

export function WholePath({ path, marker }: ElidedPathProps): ReactElement {
  const segments = path.split("/");
  const last = segments.length - 1;
  return (
    <span className="min-w-0">
      {segments.map((segment, index) => (
        <span key={index} className="inline-block max-w-full wrap-anywhere">
          {segment}
          {index < last ? "/" : <span className="whitespace-nowrap">{marker}</span>}
        </span>
      ))}
    </span>
  );
}

type ElidedPathProps = {
  path: string;
  marker: string;
};
