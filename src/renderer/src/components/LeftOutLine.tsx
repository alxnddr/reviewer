import { Fragment, type ReactElement } from "react";
import type { ReviewLeftOut } from "../../../shared/review-left-out";
import { EDITED_SINCE_LINE, LEFT_OUT_LEAD, leftOutList, type LeftOutPlace } from "@/lib/left-out";
import { cn } from "@/lib/utils";

const PLACE_STYLE: Record<LeftOutPlace, { id: string; className: string }> = {
  summary: { id: "summary-left-out", className: "mt-2 text-sm" },
  rail: { id: "rail-left-out", className: "shrink-0 border-b border-border px-3 py-2 text-xs" },
};

const EDITED_STYLE: Record<LeftOutPlace, { id: string; className: string }> = {
  summary: { id: "summary-edited-since", className: PLACE_STYLE.summary.className },
  rail: { id: "rail-edited-since", className: PLACE_STYLE.rail.className },
};

type EditedSinceLineProps = { place: LeftOutPlace };

export function EditedSinceLine({ place }: EditedSinceLineProps): ReactElement {
  const style = EDITED_STYLE[place];
  return (
    <p id={style.id} className={cn("text-text-muted", style.className)}>
      {EDITED_SINCE_LINE}
    </p>
  );
}

type LeftOutLineProps = { leftOut: ReviewLeftOut; place: LeftOutPlace };

export function LeftOutLine({ leftOut, place }: LeftOutLineProps): ReactElement {
  const { fields, files, counts } = leftOutList(leftOut);
  const style = PLACE_STYLE[place];
  const items = [
    ...fields.map((field) => ({
      key: `field:${field}`,
      node: <code className="font-mono text-xs text-foreground">{field}</code>,
    })),
    ...files.map((file) => ({
      key: `file:${file}`,
      node: <code className="font-mono text-xs text-foreground">{file}</code>,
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
