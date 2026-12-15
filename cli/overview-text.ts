import { readFrontMatter, type FrontMatter } from "../src/shared/review-files/front-matter";
import { REVIEW_MD, type ReviewFiles } from "../src/shared/review-files/names";
import { OverviewKeys } from "../src/shared/review-files/keys";
import { decodeText, splitFrontMatter } from "../src/shared/review-files/text";
import { validateOverview } from "../src/tools/review-validator";
import { folderMapOf, locatedProblems, type LocatedProblem } from "./located";

export type ExistingOverview =
  | { readonly kind: "none" }
  | { readonly kind: "placeholder" }
  | {
      readonly kind: "authored";
      readonly title: string;
      readonly verdict: string | undefined;
      readonly because: string | undefined;
      readonly about: string | undefined;
      readonly body: string;
    }
  | { readonly kind: "unreadable" };

type OverviewText =
  | { readonly kind: "none" }
  | { readonly kind: "unreadable" }
  | {
      readonly kind: "read";
      readonly entries: FrontMatter;
      readonly unknownKeys: number;
      readonly body: string;
    };

function overviewText(files: ReviewFiles): OverviewText {
  const bytes = files.get(REVIEW_MD);
  if (bytes === undefined) {
    return { kind: "none" };
  }
  const decoded = decodeText(REVIEW_MD, bytes, "markdown");
  const split = decoded.ok ? splitFrontMatter(REVIEW_MD, decoded.text) : null;
  if (split === null || !split.ok) {
    return { kind: "unreadable" };
  }
  const keys = readFrontMatter(
    REVIEW_MD,
    split.split.yaml,
    new Set(Object.keys(OverviewKeys.shape)),
  );
  return keys.ok
    ? {
        kind: "read",
        entries: keys.entries,
        unknownKeys: keys.unknownKeys.length,
        body: split.split.text,
      }
    : { kind: "unreadable" };
}

function textOf(entries: FrontMatter, key: string): string | undefined {
  const entry = entries.get(key);
  return entry?.value.kind === "text" ? entry.value.value : undefined;
}

export function existingOverview(files: ReviewFiles): ExistingOverview {
  const read = overviewText(files);
  if (read.kind !== "read") {
    return read;
  }
  const { entries, body } = read;
  const title = textOf(entries, "title") ?? "";
  const verdict = textOf(entries, "verdict");
  const because = textOf(entries, "because");
  const about = textOf(entries, "about");
  const untouched =
    title === "" &&
    verdict === undefined &&
    because === undefined &&
    about === undefined &&
    body === "" &&
    read.unknownKeys === 0;
  return untouched
    ? { kind: "placeholder" }
    : { kind: "authored", title, verdict, because, about, body };
}

export function overviewKeyProblems(files: ReviewFiles): LocatedProblem[] {
  const read = overviewText(files);
  if (read.kind !== "read") {
    return [];
  }
  const written = (key: string): string | undefined =>
    read.entries.has(key) ? (textOf(read.entries, key) ?? "") : undefined;
  const problems = validateOverview({ verdict: written("verdict"), because: written("because") });
  const because = read.entries.get("because");
  const locations = new Map(
    because === undefined ? [] : [["overview.because", { file: REVIEW_MD, line: because.at.line }]],
  );
  return locatedProblems(problems, folderMapOf(locations, { comments: [], layers: [] }));
}

export const NO_OVERVIEW_PROBLEM = {
  file: REVIEW_MD,
  line: 1,
  column: 1,
  kind: "noOverview",
  message:
    "no overview yet — write it last: rvw add overview --title 'The change in one line' < overview.md",
} as const;
