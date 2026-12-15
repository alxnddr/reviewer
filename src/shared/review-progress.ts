import * as z from "zod";
import { GitHubPostRecord } from "./github-posting";

export const DISCARD_NOTE_MAX = 4000;

export const DiscardRecord = z.object({ note: z.string().max(DISCARD_NOTE_MAX).optional() });
export type DiscardRecord = z.infer<typeof DiscardRecord>;

// Records written before 0.9.0 hold addressed/skipped/disagree: read addressed as kept, the others as discarded.
function fromOldMarks(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return raw;
  }
  const entries: [string, unknown][] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (value === "skipped" || value === "disagree") {
      entries.push([key, {}]);
    } else if (value !== "addressed") {
      entries.push([key, value]);
    }
  }
  return Object.fromEntries(entries);
}

export const ReadProgress = z.object({
  readFiles: z.record(z.string(), z.string()).default({}),
  collapsedFiles: z.array(z.string()).default([]),
  foldsSeeded: z.boolean().default(false),
  readTotal: z.number().int().nonnegative().default(0),
  resolvedComments: z.preprocess(fromOldMarks, z.record(z.string(), DiscardRecord)).default({}),
});
export type ReadProgress = z.infer<typeof ReadProgress>;

export const NO_PROGRESS: ReadProgress = {
  readFiles: {},
  collapsedFiles: [],
  foldsSeeded: false,
  readTotal: 0,
  resolvedComments: {},
};

export const ReviewProgressFile = z.object({
  version: z.literal(1),
  path: z.string().min(1),
  updated: z.iso.datetime(),
  ...ReadProgress.shape,
  // Written only by main; kept off ReadProgress so a late renderer write-back cannot overwrite a newer posting record.
  github: GitHubPostRecord.optional().catch(undefined),
});
export type ReviewProgressFile = z.infer<typeof ReviewProgressFile>;

export const ReviewProgressSummary = z.object({
  read: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type ReviewProgressSummary = z.infer<typeof ReviewProgressSummary>;

export function progressSummary(progress: ReadProgress): ReviewProgressSummary {
  return { read: Object.keys(progress.readFiles).length, total: progress.readTotal };
}

export function hasProgress(summary: ReviewProgressSummary): boolean {
  return summary.read > 0;
}
