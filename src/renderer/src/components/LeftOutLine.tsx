import { Fragment, type ReactElement } from "react";
import type { ReviewLeftOut } from "../../../shared/review-left-out";
import { LEFT_OUT_LEAD, leftOutList } from "@/lib/left-out";

/** The overview's line under the title for a file another build of rvw wrote: "Written by
 * another version of rvw. Not shown here: focus, visual." The words are `lib/left-out.ts`'s;
 * this only lays them out, the field names as code because they are the file's own words and
 * the counts as plain text, one comma-separated list. The id is for `scripts/app-drive.mjs`,
 * which reads the line in the built app. */
export function LeftOutLine({ leftOut }: { leftOut: ReviewLeftOut }): ReactElement {
  const { fields, counts } = leftOutList(leftOut);
  const items = [
    ...fields.map((field) => ({
      key: `field:${field}`,
      node: <code className="font-mono text-xs text-foreground">{field}</code>,
    })),
    ...counts.map((count) => ({ key: `count:${count}`, node: <span>{count}</span> })),
  ];
  return (
    <p id="overview-left-out" className="mt-2 text-sm text-text-muted">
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
