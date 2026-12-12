import { Fragment, type ReactElement } from "react";
import type { ReviewLeftOut } from "../../../shared/review-left-out";
import { LEFT_OUT_LEAD, leftOutList, type LeftOutPlace } from "@/lib/left-out";
import { cn } from "@/lib/utils";

/** Each place's own look: under the overview's title, a quiet line like the branch line above
 * it; at the head of the rail, a block in the rail's small type with the overview row's rule
 * under it, in the slot that row holds for a review with an overview. The ids are for
 * `scripts/app-drive.mjs`, which reads the line in the built app and checks where it is. */
const PLACE_STYLE: Record<LeftOutPlace, { id: string; className: string }> = {
  overview: { id: "overview-left-out", className: "mt-2 text-sm" },
  rail: { id: "rail-left-out", className: "shrink-0 border-b border-border px-3 py-2 text-xs" },
};

/** The line for a file another build of rvw wrote: "Written by another version of rvw. Not
 * shown here: focus, visual." The words and the place are `lib/left-out.ts`'s; this only lays
 * them out, the field names as code because they are the file's own words and the counts as
 * plain text, one comma-separated list. */
type LeftOutLineProps = { leftOut: ReviewLeftOut; place: LeftOutPlace };

export function LeftOutLine({ leftOut, place }: LeftOutLineProps): ReactElement {
  const { fields, counts } = leftOutList(leftOut);
  const style = PLACE_STYLE[place];
  const items = [
    ...fields.map((field) => ({
      key: `field:${field}`,
      node: <code className="font-mono text-xs text-foreground">{field}</code>,
    })),
    ...counts.map((count) => ({ key: `count:${count}`, node: <span>{count}</span> })),
  ];
  return (
    <p id={style.id} className={cn("text-text-muted", style.className)}>
      {LEFT_OUT_LEAD}{" "}
      {items.map((item, index) => (
        <Fragment key={item.key}>
          {index > 0 && ", "}
          {item.node}
        </Fragment>
      ))}
      .
    </p>
  );
}
