import { placeSpelling } from "../src/shared/markdown";
import type { ReviewComment } from "../src/shared/review";
import type { Carried, GoneReason } from "../src/tools/review-carry";
import { shownField, widest } from "./shown-text";

export type CarriedFinding = {
  readonly id: string;
  readonly comment: ReviewComment;
  readonly carried: Carried;
};

export type WrittenFinding = { readonly id: string; readonly was: string };

export type Into = { readonly draft: string; readonly written: readonly WrittenFinding[] };

const GONE: { readonly [R in GoneReason]: string } = {
  fileDeleted: "file deleted",
  linesRemoved: "lines deleted",
  noLongerDeleted: "the change no longer deletes these lines",
  fileNotChanged: "the change no longer touches this file",
};

export function carryText(findings: readonly CarriedFinding[], into: Into | null): string {
  const rows = findings.map(({ id, comment, carried }) => {
    const from = placeSpelling(comment);
    const to = carried.status === "gone" ? from : placeSpelling(carried.to);
    return {
      id,
      status: carried.status,
      place: shownField(to === from ? from : `${from} → ${to}`),
      reason: reasonOf(comment, carried),
    };
  });
  const idWidth = widest(rows.map((row) => row.id));
  const placeWidth = widest(rows.map((row) => row.place));
  const lines = rows.map(
    (row) =>
      `${row.id.padEnd(idWidth)} ${row.status.padEnd(STATUS_WIDTH)}  ${row.place.padEnd(placeWidth)}  ${row.reason}`,
  );
  if (rows.length === 0) {
    lines.push("no findings to carry");
  }
  if (into !== null) {
    const { draft, written } = into;
    lines.push(
      written.length === 0
        ? `nothing written into ${draft}: every finding is gone`
        : `wrote into ${draft}: ${written.map((finding) => `${finding.id} (was ${finding.was})`).join(", ")}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

const STATUS_WIDTH = "unchanged".length;

function reasonOf(comment: ReviewComment, carried: Carried): string {
  switch (carried.status) {
    case "unchanged": {
      const renamed = carried.to.file === comment.file ? "" : ", file renamed";
      const { moved } = carried;
      if (moved === 0) {
        return `lines untouched${renamed}`;
      }
      return `lines untouched${renamed}, moved ${moved > 0 ? "down" : "up"} ${Math.abs(moved)}`;
    }
    case "changed":
      return "lines edited since: re-examine";
    case "gone":
      return GONE[carried.why];
  }
}
